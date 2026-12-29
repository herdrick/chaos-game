import { create, all } from 'https://cdn.jsdelivr.net/npm/mathjs@15/+esm';

import * as THREE from '../lib/three/0.172.0/three.module.js';
import { OrbitControls } from '../lib/three/0.172.0/examples/jsm/controls/OrbitControls.js';
import * as PointsOnNSphere from './points-on-n-sphere.js?v=d6db03bb';
import { createSoundControls, noteToHz } from './sound-controls.js';
import { createPolarPlayer } from './polar-player.js';
import { createPlotPlayer, POINTS_PER_BATCH } from './plot-player.js';
import { formatValue } from './mathjs-errors.js?v=e992cd6';
import { TextNotLoadedYet, WrongValueError, isUserCodeError, parseStatements, runUserCode, showUserCodeError } from './user-code-errors.js?v=c1ddd29';
// we can't import noUiSlider in this way. ChatGPT: "noUiSlider’s distribution has been stuck in UMD-only for years — it never added a proper ESM export"

const math = create(all);

// Three.js scene variables
let scene, renderer, controls;
let camera; // the one in use: perspectiveCamera or orthographicCamera
let perspectiveCamera, orthographicCamera;
let pointsGeometry, pointsMaterial, pointsMesh;
let targetMeshes = [];
let targets = [];

// The page starts with a flat view: from straight above, by the orthographic camera. If the first plot has 3D points, the view turns to show that.
// After that, only the user moves or switches the camera.
const FLAT_CAMERA_POSITION = getTurnedCameraPosition(0);
const CAMERA_POSITION_3D = getTurnedCameraPosition(1);
const CAMERA_TARGET = new THREE.Vector3(0, 0, 0);
const CAMERA_TURN_MS = 2000;
let plotIs3D = false;
let cameraIsUsers = false; // true once the first plot is done, a share link set the camera, or the user moved it
let cameraTurnStart = null; // the time when the turn started, or null if the camera isn't turning
let axesHelper = null;
let polarPlayer = null;
let plotPlayer = null;

// MathJS system variables (from 2D version)
const SPHERE_RADIUS = 500;
const VERTEX_RADIUS = 8;
const VERBOSE = false;
const CHUNK_SIZE = 10000;
let isDragging = false;
let draggedVertexIndex = -1;

// Store user control values
const slidersValuesCache = new Map();
const sliderDefaults = new Map();
const sliderInstances = new Map(); // the noUiSlider objects currently on the page, keyed by label

function getRandomVisiblePoint() {
    const x = (Math.random() - 0.5) * SPHERE_RADIUS;
    const y = (Math.random() - 0.5) * SPHERE_RADIUS;
    const z = (Math.random() - 0.5) * SPHERE_RADIUS;
    return math.matrix([x, y, z]);
}

// Where the camera is when it has made this fraction of the turn from the flat view (0) to the 3D view (1)
function getTurnedCameraPosition(fraction) {
  const distance = 860;
  const tilt = Math.max(0.7 * fraction, 0.00001); // away from the z axis. Never exactly 0, so that x points right and y points up in the flat view.
  const spin = 0.4 * fraction; // around the z axis
  return new THREE.Vector3(Math.sin(tilt) * Math.sin(spin), -Math.sin(tilt) * Math.cos(spin), Math.cos(tilt)).multiplyScalar(distance);
}

// Initialize Three.js scene
function initThreeJS() {
  const container = document.getElementById('threejs-container');

  // Scene setup
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a2e);

  // Camera setup
  perspectiveCamera = new THREE.PerspectiveCamera(75, container.offsetWidth / container.offsetHeight, 0.1, 10000);
  orthographicCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000); // updateProjection() sets the real size
  // Set Z as the up direction for mathematical-style visualization
  perspectiveCamera.up.set(0, 0, 1);
  orthographicCamera.up.set(0, 0, 1);
  camera = orthographicCamera;
  camera.position.copy(FLAT_CAMERA_POSITION);

  // Renderer setup
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    preserveDrawingBuffer: false
  });
  renderer.setSize(container.offsetWidth, container.offsetHeight);
  container.appendChild(renderer.domElement);

  // Controls setup
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.rotateSpeed = 0.7;
  controls.zoomSpeed = 0.8;
  controls.panSpeed = 1.0;
  controls.minDistance = 5;
  controls.maxDistance = 4000;

  controls.target.copy(CAMERA_TARGET);
  controls.addEventListener('start', () => { // the user took over
    cameraTurnStart = null;
    cameraIsUsers = true;
  });

  updateProjection();

  // Add coordinate axes helper
  axesHelper = new THREE.AxesHelper(SPHERE_RADIUS + 50);
  scene.add(axesHelper);

  // Handle window resize
  window.addEventListener('resize', onWindowResize);

  animate();
}

function onWindowResize() {
  const container = document.getElementById('threejs-container');
  updateProjection();
  renderer.setSize(container.offsetWidth, container.offsetHeight);
}

// Fits the camera to the container. The orthographic camera shows as much as the perspective camera would, at the target's distance.
function updateProjection() {
  const container = document.getElementById('threejs-container');
  const aspect = container.offsetWidth / container.offsetHeight;
  if (camera === orthographicCamera) {
    const halfHeight = camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(perspectiveCamera.fov / 2));
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.right = halfHeight * aspect;
    camera.left = -halfHeight * aspect;
  } else {
    camera.aspect = aspect;
  }
  camera.updateProjectionMatrix();
}

// The orthographic camera zooms without moving. This is the position that gives the same view without zoom.
function getUnzoomedCameraPosition() {
  return camera.position.clone().sub(controls.target).divideScalar(camera.zoom).add(controls.target);
}

function moveCamera(position, target) {
  camera.position.copy(position);
  camera.zoom = 1;
  controls.target.copy(target);
  controls.update();
  updateProjection();
}

// mode is 'perspective' or 'orthographic'
function setCameraMode(mode) {
  const position = getUnzoomedCameraPosition();
  camera = mode === 'orthographic' ? orthographicCamera : perspectiveCamera;
  controls.object = camera;
  moveCamera(position, controls.target);
  document.getElementById('perspectiveCameraBtn').classList.toggle('active', camera === perspectiveCamera);
  document.getElementById('orthographicCameraBtn').classList.toggle('active', camera === orthographicCamera);
}

// Call this when a plot is done
function updateViewForPlot(is3D) {
  plotIs3D = is3D;
  if (is3D && !cameraIsUsers) {
    setCameraMode('perspective');
    cameraTurnStart = performance.now();
  }
  cameraIsUsers = true;
}

function turnCamera() {
  const progress = Math.min((performance.now() - cameraTurnStart) / CAMERA_TURN_MS, 1);
  const angle = THREE.MathUtils.smoothstep(progress, 0, 1);
  camera.position.copy(getTurnedCameraPosition(angle));
  if (progress === 1) cameraTurnStart = null;
}

function toggleScaffolding(visible) {
  axesHelper.visible = visible;
  document.getElementById('mouse-help').hidden = !visible;
  targetMeshes.forEach(mesh => {
    mesh.visible = visible;
  });
}

function animate() {
  requestAnimationFrame(animate);
  if (cameraTurnStart !== null) turnCamera();
  controls.update();
  if (plotPlayer) plotPlayer.update();
  if (polarPlayer) polarPlayer.updateBar();
  renderer.render(scene, camera);
}

// Function to create a user control (from 2D version)
function createUserControl(label, min, max, defaultValue, clearPointsWhenChanged = true, options = {}) {
  const container = document.createElement('div');
  container.className = 'slider';
  if (options.display === 'inline') {
    container.classList.add('slider-inline');
  }

  const labelContainer = document.createElement('div');
  labelContainer.className = 'label-container';

  const labelElem = document.createElement('label');
  labelElem.textContent = label + ': \u00A0\u00A0\u00A0';
  labelContainer.appendChild(labelElem);
  const valueDisplay = document.createElement('span');
  valueDisplay.className = 'value-display';
  labelContainer.appendChild(valueDisplay);

  container.appendChild(labelContainer);

  const slider = document.createElement('div');
  container.appendChild(slider);

  sliderDefaults.set(label, defaultValue);

  const { display, ...sliderOptions } = options;

  noUiSlider.create(slider, {
    start: defaultValue,
    connect: true,
    range: {'min': min, 'max': max},
    step: 0.01,  // i wanted to try 0.1 but anything less granular than the value which was used when a Share link is created can cause a hard to fix problem: the value can be out of phase with multiples of the new step. We have legacy links out there that were created with step 0.01.
    format: { to: value => Number(value.toFixed(10)), from: Number },  // without this, values are rounded to 2 decimals
    ...sliderOptions  // this can contain 'step' in which case it overrides the above value of 0.01 (or whatever the user wrongly specifies)
  });
  sliderInstances.set(label, slider.noUiSlider);

  const sliderDisplayPrecision = slider.noUiSlider.options.step ? Math.max(0, Math.ceil(-Math.log10(Math.abs(slider.noUiSlider.options.step)))) : 2;

  // Check for value from Share link and update if exists
  if (window.sharedSliderValues && window.sharedSliderValues[label] !== undefined) {
    slider.noUiSlider.set(window.sharedSliderValues[label]);
  }

  slidersValuesCache.set(label, slider.noUiSlider.get());
  valueDisplay.innerHTML = '<big>' + slidersValuesCache.get(label).toFixed(sliderDisplayPrecision) + '</big>';
  updateResetButtonVisibility();

  slider.noUiSlider.on('update', function(values) {
    const newValue = parseFloat(values[0]);
    const oldValue = slidersValuesCache.get(label);
    if (newValue !== oldValue) {
      slidersValuesCache.set(label, newValue);
      valueDisplay.innerHTML = '<big>' + newValue.toFixed(sliderDisplayPrecision) + '</big>';
      updateResetButtonVisibility();
      // now we start a new generation of drawing. this is how we get 'live' control from a slide -- the slider is live, but the old generation is not.
      if (clearPointsWhenChanged) {
        clearTimeout(generateAndDraw.regenerateTimeout);
        generateAndDraw.regenerateTimeout = setTimeout(() => generateAndDraw(true), 200);
      } else {
        applySliderValue(label);
      }
    }
  });

  return container;
}

// Puts the new value of a slider into the variables of the current run, without starting a new one. If points are still
// being plotted then the rest of them use it, and sound uses it right away.
function applySliderValue(label) {
  if (!currentRun) return;
  const { scope, initializationCode } = currentRun;
  const node = math.parse(initializationCode);
  const statements = node.isBlockNode ? node.blocks.map(block => block.node) : [node];
  const isThisSlider = n => n.isFunctionNode && n.fn.name === 'createSlider' && (!n.args[0]?.isConstantNode || n.args[0].value === label);

  // Run the statement that has the slider again, and then the ones that depend on a variable that this changed
  const changed = new Set();
  for (const statement of statements) {
    if (statement.filter(n => isThisSlider(n) || (n.isSymbolNode && changed.has(n.name))).length === 0) continue;
    const name = statement.isAssignmentNode ? statement.object.name : null;
    const oldValue = scope[name];
    statement.evaluate(scope);
    if (name && scope[name] !== oldValue) changed.add(name);
  }
}

function resetAllSliders() {
    for (const [label, instance] of sliderInstances.entries()) {
        instance.set(sliderDefaults.get(label));
    }
}

function updateResetButtonVisibility() {
    const allAtDefaults = Array.from(sliderDefaults.entries()).every(([label, defaultValue]) => {
        const currentValue = slidersValuesCache.get(label);
        return currentValue === undefined || Math.abs(currentValue - defaultValue) < 0.001;
    });

    const resetBtn = document.getElementById('resetSlidersBtn');
    if (resetBtn) {
        resetBtn.style.display = allAtDefaults ? 'none' : 'inline-block';
    }
}

function hasKey(obj, key) {
  const type = obj === null ? 'null' : typeof obj;
  const className = (obj && obj.constructor && obj.constructor.name) || type;

  const valueStr = (
    obj === null || obj === undefined
      ? ', i.e. nothing'
      : ', ' + math.format(obj)
  );

  if (
    typeof obj !== 'object' ||
    obj === null ||
    Object.getPrototypeOf(obj) !== Object.prototype
  ) {
    throw new Error(
      `First argument to hasKey() must be a plain Object, like {"foo": 123}, instead got a ${className}${valueStr}.`
    );
  }

  try {
    void obj[key];
  } catch (e) {
    throw new Error(`Key "${math.format(key)}" is not usable as a property key: ${e.message}`);
  }

  return key in obj;
}

let writeToDOMDiv = null;
let writeToDOMLastOutput = [];
let writeToDOMCurrentOutput = [];
let writeToDOMRepetitionCount = 1;

function writeToDOM(...args) {
  if (!writeToDOMDiv) {
    writeToDOMDiv = document.createElement('div');
    writeToDOMDiv.style.cssText = 'background: #f0f0f0; padding: 10px; margin: 10px 0; border-radius: 4px; font-family: monospace; white-space: pre-wrap;';
    const errorDiv = document.getElementById('errorMessage');
    errorDiv.parentNode.insertBefore(writeToDOMDiv, errorDiv);
  }

  const text = args.map(arg => String(arg)).join(' ');

  const writeToDOMTextNode = document.createTextNode(text + '\n');
  writeToDOMDiv.appendChild(writeToDOMTextNode);
  writeToDOMCurrentOutput.push(text);
  return "write: " + text
}

function createTargetMeshes() {
  // Remove old vertex spheres
  targetMeshes.forEach(vertex => {
    scene.remove(vertex);
  });
  targetMeshes = [];
  const showScaffolding = document.getElementById('scaffolding-toggle').checked;
  for (const [x = 0, y = 0, z = 0] of targets.toArray()) { // targets can be 1D or 2D, like the points in drawPoints3D()
    const geometry = new THREE.SphereGeometry(4);
    const material = new THREE.MeshPhongMaterial({ color: 0x4285F4 });
    const vertexMesh = new THREE.Mesh(geometry, material);
    vertexMesh.position.set(x, y, z);
    vertexMesh.visible = showScaffolding;
    scene.add(vertexMesh);
    targetMeshes.push(vertexMesh);
  };

  // Add lighting for the spheres
  if (!scene.getObjectByName('ambient-light')) {
    const ambientLight = new THREE.AmbientLight(0x404040, 0.4);
    ambientLight.name = 'ambient-light';
    scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
    directionalLight.position.set(1, 1, 1);
    directionalLight.name = 'directional-light';
    scene.add(directionalLight);
  }
}

// Checks a value that the user's code has set, so that a wrong one gives an error message that says so.
// depth is how deeply nested it has to be: 1 for a list, 2 for a matrix, which is a list of lists.
function checkNesting(value, depth, name, expected) {
  if (!math.isMatrix(value) || value.size().length !== depth) {
    throw new WrongValueError(`${name} has to be ${expected}, but it is ${formatValue(math, value)}.`);
  }
}

function checkTargetPoints(targetPoints) {
  const isEmpty = math.isMatrix(targetPoints) && targetPoints.size()[0] === 0; // that means no targets
  if (!isEmpty) checkNesting(targetPoints, 2, 'targetPoints', 'a matrix with one target per row, like [[0, 0, 0], [100, 200, 300]]');
}

// What fetchText() has loaded, by URL: the text, or an error if that failed, or a promise while it is still loading
const fetchedTexts = new Map();

async function loadText(url) {
  try {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error(`status ${response.status}`);
    fetchedTexts.set(url, await response.text());
  } catch (error) {
    fetchedTexts.set(url, new Error(`fetchText() couldn't load ${url} (${error.message})`));
  }
}

// MathJS code can't wait for anything. So the first call starts loading and throws, and when the text has arrived all the
// code runs again from the start.
function fetchText(url, pattern) {
  if (!fetchedTexts.has(url)) fetchedTexts.set(url, loadText(url));
  const text = fetchedTexts.get(url);
  if (text instanceof Promise) throw new TextNotLoadedYet(url, text);
  if (text instanceof Error) {
    queueMicrotask(() => fetchedTexts.delete(url)); // so that the next run tries again, but not runUserCode() when it looks for the cause
    throw text;
  }
  return pattern === undefined ? text : (text.match(new RegExp(pattern, 'gm')) ?? []).join('');
}

let currentRun = null; // { scope, initializationCode } of the latest generation
let currentGenerationId = 0;
function generatePoints(consumePoints) {
  const generationId = ++currentGenerationId;

  const nextVertexAndPointMathJSCodeString = document.getElementById("nextVertexAndPointMathJSCode").value;

  const initializationMathJSCodeString = document.getElementById("initializationMathJSCode").value;

  // Rebuild the sliders if either code pane was edited, but not when a slider triggered this generation
  const initCodeChanged = initializationMathJSCodeString !== generateAndDraw.lastInitCode;
  const mainCodeChanged = nextVertexAndPointMathJSCodeString !== generateAndDraw.lastCode;
  if (!generateAndDraw.regenerateTimeout && (initCodeChanged || mainCodeChanged)) {
    // Values from a Share link belong to the init code they came with, so they must not override edited init code
    if (initCodeChanged && generateAndDraw.lastInitCode !== undefined) {
      window.sharedSliderValues = undefined;
    }
    document.getElementById('sliders').innerHTML = '';
    slidersValuesCache.clear();
    sliderInstances.clear();
    soundControls.removePlayButtons();
    updateResetButtonVisibility();
    generateAndDraw.lastInitCode = initializationMathJSCodeString;
    generateAndDraw.lastCode = nextVertexAndPointMathJSCodeString;
  }

  const initializationStatements = parseStatements(math, initializationMathJSCodeString, 'Initialization code');
  const nextPointStatements = parseStatements(math, nextVertexAndPointMathJSCodeString, 'Code to calculate the next point');
  const allStatements = [...initializationStatements, ...nextPointStatements];

  let currentStep = 0;

  const scope = {
    math: math,
    currentPoint: getRandomVisiblePoint(),  // the default init code currently overrides this.
    currentPointColor: math.matrix([255, 255, 255]),
    hasKey: hasKey,
    write: writeToDOM,
    fetchText: fetchText,
    noteToHz: noteToHz,
    createPlayButton: soundControls.addPlayButton,
    createSlider: function(label, min, max, defaultValue, options = {}) {
      // Backward compatibility: if options is a boolean, convert it
      if (typeof options === 'boolean') {
        options = {clearPointsWhenChanged: options};
      }

      const clearPointsWhenChanged = options.clearPointsWhenChanged !== undefined
        ? options.clearPointsWhenChanged
        : true;

      const sliders = document.getElementById('sliders');
      if (!slidersValuesCache.has(label)) {
        VERBOSE && console.log(`This control does not exist yet, creating it now: "${label}" (${min} to ${max}, default: ${defaultValue})`);
        const control = createUserControl(label, min, max, defaultValue, clearPointsWhenChanged, options);
        sliders.appendChild(control);
      }
      return slidersValuesCache.get(label); // this is the only place where the value of a slider becomes available to the MathJS code
    }
  };

  scope['approximateEquidistantPointsOnSphere'] = function(count, dimensions) {
    const equidistantPoints = PointsOnNSphere.getEquidistantPointsOnNSphere(dimensions, count);
    return math.matrix(equidistantPoints);
  }
  // Old name, kept so that existing shared links (which contain the user's code) still work.
  scope['getEquidistantPointsOnSphere'] = scope['approximateEquidistantPointsOnSphere'];

  let showStuff = null;
  let firstTime = true;

  // Execute initialization code once per generation
  runUserCode(math, initializationStatements, scope, allStatements);

  currentRun = { scope, initializationCode: initializationMathJSCodeString };
  soundControls.stopIfButtonIsGone();

  // Fallback defaults for user-settable values
  const DEFAULT_TARGETS_COUNT = 4;
  const DEFAULT_POINTS_COUNT = 100000;
  const DEFAULT_OPACITY = 1;

  if (scope.targetsCount === undefined) {
    console.info('targetsCount not set by user code, using default:', DEFAULT_TARGETS_COUNT);
    scope.targetsCount = DEFAULT_TARGETS_COUNT;
  }
  if (scope.pointsCount === undefined) {
    console.info('pointsCount not set by user code, using default:', DEFAULT_POINTS_COUNT);
    scope.pointsCount = DEFAULT_POINTS_COUNT;
  }
  if (scope.opacity === undefined) {
    console.info('opacity not set by user code, using default:', DEFAULT_OPACITY);
    scope.opacity = DEFAULT_OPACITY;
  }

  // Update scope with current target points after initialization MathJS executes
  if (scope['targetPoints'] === undefined) {
    // default targets: spread (approximately, typically) evenly the desired number of targets around on the 3D unit sphere (genus 0), then scale
    scope['targetPoints'] = math.multiply(math.matrix(PointsOnNSphere.getEquidistantPointsOnNSphere(3, scope.targetsCount)), SPHERE_RADIUS);
  }
  checkTargetPoints(scope.targetPoints);
  targets = scope['targetPoints'];
  createTargetMeshes();
  scope['targetPointsLength'] = targets.size()[0];

  const steps = scope.pointsCount;

  return new Promise((resolve, reject) => {
    // Only the first chunk runs inside of the promise. Without this, errors in later ones would go nowhere.
    function generateChunkOrReject() {
      try {
        generateChunk();
      } catch (error) {
        reject(error);
      }
    }

    function generateChunk() {
      if (generationId !== currentGenerationId) {
        reject(new Error('Generation cancelled'));
        return;
      }
      const pointsPositions = [];
      const pointsRawColors = [];
      const pointsPitches = []; // undefined unless the user's code sets them
      const endStep = Math.min(currentStep + (plotPlayer.isPlaying() ? POINTS_PER_BATCH : CHUNK_SIZE), steps);
      for (let i = currentStep; i < endStep; i++) {
        let currentPointArray = null;
        writeToDOMCurrentOutput = [];
        showStuff = (VERBOSE && (firstTime || (i % 1000000 == 0)));
        if (showStuff) {
          console.log("i:", i);
          console.log("currentPoint:", scope.currentPoint);
        }
        checkNesting(scope.currentPoint, 1, i === 0 ? 'currentPoint' : 'nextPoint', 'a list of coordinates, like [100, 200, 300]');
        currentPointArray = scope.currentPoint.toArray();
        const rawColor = scope.nextPointColor !== undefined ? scope.nextPointColor : scope.currentPointColor; // point color remains set across iterations by default
        checkNesting(rawColor, 1, 'nextPointColor', 'a list of 3 or 4 numbers, like [255, 0, 0]');
        pointsPositions.push(currentPointArray);
        pointsRawColors.push(rawColor);
        pointsPitches.push(scope.nextPointPitch ?? scope.currentPointPitch); // like the color, it remains set


        runUserCode(math, nextPointStatements, scope, allStatements);

        // Update currentPoint from nextPoint for next iteration
        if (scope.nextPoint !== undefined) {
          scope.currentPoint = scope.nextPoint;
          scope.nextPoint = undefined;
        }

        // MathJS users can change scope.targetPoints. If so we need to update scope.targetPointsLength. Note that this is the only good reason to have a global 'targets' variable.
        if (scope.targetPoints !== targets) {
             checkTargetPoints(scope.targetPoints);
             targets = scope.targetPoints;
             scope.targetPointsLength = targets.size()[0]
        }
        if (scope.nextPointColor !== undefined) {
          scope.currentPointColor = scope.nextPointColor;
          scope.nextPointColor = undefined;
        }
        if (scope.nextPointPitch !== undefined) {
          scope.currentPointPitch = scope.nextPointPitch;
          scope.nextPointPitch = undefined;
        }

        // Handle write() output repetition logic (from 2D version)
        if (writeToDOMCurrentOutput.length > 0 &&
            writeToDOMCurrentOutput.length === writeToDOMLastOutput.length &&
            writeToDOMCurrentOutput.every((val, idx) => val === writeToDOMLastOutput[idx])) {
          if (writeToDOMDiv) {
            const lines = writeToDOMDiv.childNodes;
            for (let j = 0; j < writeToDOMCurrentOutput.length; j++) {
              if (lines.length > 0) {
                writeToDOMDiv.removeChild(lines[lines.length - 1]);
              }
            }
            if (writeToDOMRepetitionCount > 1) {
              if (lines.length > 0) {
                writeToDOMDiv.removeChild(lines[lines.length - 1]);
              }
            }
            writeToDOMRepetitionCount++;
            const countNode = document.createElement('i');
            if (writeToDOMLastOutput.length === 1) {
              countNode.textContent = `(repeated "${writeToDOMLastOutput[0]}" x ${writeToDOMRepetitionCount})\n`;
            } else {
              const statementsText = writeToDOMLastOutput.map(s => s).join('\n');
              countNode.textContent = `(repeated ${writeToDOMLastOutput.length} writes:\n${statementsText}\nx ${writeToDOMRepetitionCount})\n`;
            }
            writeToDOMDiv.appendChild(countNode);
          }
        } else {
          writeToDOMRepetitionCount = 1;
          writeToDOMLastOutput = [...writeToDOMCurrentOutput];
        }

        firstTime = false;
      }

      currentStep = endStep;
      const goOn = () => {
        if (currentStep < steps) {
          setTimeout(generateChunkOrReject, 0);
        } else {
          resolve();
        }
      };
      // When the points are played as sound, this is a promise to wait for
      const consumed = consumePoints(currentStep / steps, pointsPositions, pointsRawColors, pointsPitches, scope.opacity);
      if (consumed) consumed.then(goOn); else goOn();
    }

    generateChunkOrReject();
  });
}


// A global or module-level variable to store the default alpha value
//const defaultAlpha = 0.5;

const clamp255i = x => (x <= 0 ? 0 : (x >= 255 ? 255 : x|0)); // clamp. "x|0" is Bitwise-OR with 0, JS idiom for truncating a number to a 32-bit signed integer

// pack (r,g,b,aByte) into a single signed 32-bit int: a in top 8 bits
const packRGBA = (r, g, b, aByte) => ((aByte & 255) << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);

// unpack back out
const unpackRGBA = k => ({
  aByte: (k >>> 24) & 255,
  r:     (k >>> 16) & 255,
  g:     (k >>> 8)  & 255,
  b:     (k)        & 255
});

/* This function gained, in commit ffc3d34, a important opt for the end user -- clamped colors to 0 thru 255, ints only. This greatly reduced mesh count for some MathJS code. But also ChatGPT did a lot of general opt which appears to have done nothing in the usual case, see "... No noticeable speedup in this https://tinyurl.com/43b4wn2j" in that commit's msg. So be aware that simplifying this function should always be on the table. Details: https://github.com/herdrick/chaos-game/issues/83 */
// growingMeshes: optional map to keep meshes in between calls. With it, points are added to the mesh of their color. Without it, every call makes new meshes, which is too many when there are only a few points per call.
function drawPoints3D(pointsPositions, pointsColors, pointsPitches, defaultAlpha, growingMeshes = null) {
  const groups = new Map();

  for (let i = 0; i < pointsPositions.length; i++) {
    const raw = pointsColors[i].toArray();
    const r = clamp255i(raw[0]);
    const g = clamp255i(raw[1]);
    const b = clamp255i(raw[2]);
    const a = raw[3];

    const alpha = (a === undefined ? defaultAlpha : a);
    const aByte = (alpha <= 0 ? 0 : (alpha >= 1 ? 255 : (alpha * 255 + 0.5) | 0));

    const key = packRGBA(r, g, b, aByte);
    let bucket = groups.get(key);
    if (bucket === undefined) {
      bucket = { positions: [], pitches: [] };
      groups.set(key, bucket);
    }
    bucket.positions.push(pointsPositions[i]);
    bucket.pitches.push(pointsPitches[i]);
  }

  // Build one mesh per group key
  for (const [key, { positions: group, pitches }] of groups) {
    const { r, g, b, aByte } = unpackRGBA(key);
    const alphaFloat = aByte / 255;
    if (alphaFloat === 0) continue;

    const positions = new Float32Array(group.length * 3);
    for (let i = 0; i < group.length; i++) {
      const p = group[i];
      const idx = i * 3;
      positions[idx]     = p[0] ?? 0; // if this is a 0D point, then x=0  :)
      positions[idx + 1] = p[1] ?? 0; // if this is a 1D point, then y=0
      positions[idx + 2] = p[2] ?? 0; // if this is a 2D point, then z=0
    }

    if (growingMeshes?.has(key)) {
      const mesh = growingMeshes.get(key);
      appendPositions(mesh, positions);
      for (const pitch of pitches) mesh.userData.pitches.push(pitch);
      continue;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.PointsMaterial({
      size: 2,
      vertexColors: false,
      transparent: aByte < 255,
      color: new THREE.Color(r/255, g/255, b/255),
      opacity: alphaFloat,
      sizeAttenuation: false
    });

    const mesh = new THREE.Points(geometry, material);
    mesh.userData.pitches = pitches;
    scene.add(mesh);
    if (growingMeshes) {
      geometry.setDrawRange(0, group.length);
      mesh.frustumCulled = false; // its bounds would have to be calculated again every time it grows
      growingMeshes.set(key, mesh);
    }
  }
  polarPlayer.plotChanged();
}

// The position array has room to spare at the end, so that it doesn't have to be replaced every time. The draw range says how much is in use.
function appendPositions(mesh, positions) {
  const used = mesh.geometry.drawRange.count * 3;
  const needed = used + positions.length;
  let attribute = mesh.geometry.getAttribute('position');
  if (needed > attribute.array.length) {
    const array = new Float32Array(Math.max(needed * 2, 3000));
    array.set(attribute.array.subarray(0, used));
    attribute = new THREE.BufferAttribute(array, 3);
    mesh.geometry.dispose();
    mesh.geometry = new THREE.BufferGeometry();
    mesh.geometry.setAttribute('position', attribute);
  }
  attribute.array.set(positions, used);
  attribute.addUpdateRange(used, positions.length);
  attribute.needsUpdate = true;
  mesh.geometry.setDrawRange(0, needed / 3);
}



function toggleProgressIndicator(show) {
  const progressIndicator = document.getElementById('progress-indicator');
  progressIndicator.style.display = show ? 'block' : 'none';
}

const plottedMeshes = new Map(); // for the points of the current run that are plotted with sound, see drawPoints3D()

async function generateAndDraw(clearPoints = true) {
  // Yield before touching anything. There must be no await between here and generatePoints(), which is what cancels
  // the previous generation: otherwise that generation could draw more of its points after we've cleared them. See #114.
  await new Promise(resolve => setTimeout(resolve, 5));

  const generationId = currentGenerationId + 1;

  // Clear the write() log
  if (writeToDOMDiv) {
    writeToDOMDiv.innerHTML = '';
  }
  writeToDOMLastOutput = [];
  writeToDOMCurrentOutput = [];
  writeToDOMRepetitionCount = 1;

  // Clear any previous error message
  document.getElementById('errorMessage').innerHTML = '';

  // Hide generate buttons and show stop button
  document.getElementById('generateBtn').style.visibility = 'hidden';
  document.getElementById('generateAddBtn').style.visibility = 'hidden';
  document.getElementById('stopBtn').style.display = 'inline-block';

  try {
    plotPlayer.reset();
    plottedMeshes.clear();

    // Clear existing points only if requested
    if (clearPoints) {
      // Clear the entire scene of points
      scene.children.filter(child => child instanceof THREE.Points).forEach(points => {
        scene.remove(points);
        if (points.geometry) points.geometry.dispose();
        if (points.material) points.material.dispose();
      });
      polarPlayer.plotChanged();
      // Also clear the canvas buffer
      renderer.clear();
    }

    toggleProgressIndicator(true);

    let is3D = !clearPoints && plotIs3D; // when adding points, the old ones still count
    try {
      // TODO: consider putting the progress indicator thing in drawPoints3D() to simplify this call to generatePoints()
      await generatePoints((progress, pointsPositions, pointsRawColors, pointsPitches, defaultAlphaValue) => {
        // Skip the first point: it's the arbitrary starting point, which can be 3D even if the code then makes only 2D points
        is3D ||= pointsPositions.some((point, i) => i > 0 && point.length > 2);
        if (plotPlayer.isPlaying()) {
          toggleProgressIndicator(false); // this can go on for an hour, and the points can be seen to appear
          return plotPlayer.addPoints(pointsPositions, pointsRawColors, pointsPitches, defaultAlphaValue, progress === 1);
        }
        document.getElementById('progress-indicator').textContent =
          `Generating points... ${Math.round(progress * 100)}%`;
        drawPoints3D(pointsPositions, pointsRawColors, pointsPitches, defaultAlphaValue);
      });
      updateViewForPlot(is3D);

      toggleProgressIndicator(false);
    } catch (error) {
      if (error instanceof TextNotLoadedYet) {
        document.getElementById('progress-indicator').textContent = `Loading ${error.url}...`;
        await error.loading;
        if (generationId === currentGenerationId) return generateAndDraw(clearPoints);
        return;
      }
      if (error.message !== 'Generation cancelled') {
        toggleProgressIndicator(false);
        if (isUserCodeError(error)) {
          showUserCodeError(document.getElementById('errorMessage'), error);
        }
        throw error;
      }
      return;
    }
  } finally {
    if (generationId === currentGenerationId) {
      document.getElementById('generateBtn').style.visibility = 'visible';
      document.getElementById('generateAddBtn').style.visibility = 'visible';
      document.getElementById('stopBtn').style.display = 'none';
    }
    generateAndDraw.regenerateTimeout = null;
  }
}

// Share functionality (adapted from 2D version)
function generateShareableLink() {
  const initCode = document.getElementById('initializationMathJSCode').value;
  const mainCode = document.getElementById('nextVertexAndPointMathJSCode').value;

  const cameraPosition = getUnzoomedCameraPosition();

  const shareData = {
    initCode: initCode,
    mainCode: mainCode,
    sliders: Object.fromEntries(slidersValuesCache),
    camera: {
      mode: camera === orthographicCamera ? 'orthographic' : 'perspective',
      position: {
        x: cameraPosition.x,
        y: cameraPosition.y,
        z: cameraPosition.z
      },
      target: {
        x: controls.target.x,
        y: controls.target.y,
        z: controls.target.z
      }
    }
  };

  return buildShareUrl(shareData);
}

function buildShareUrl(shareData) {
  const encodedData = encodeURIComponent(btoa(JSON.stringify(shareData)));
  const baseUrl = window.location.origin + window.location.pathname;
  return `${baseUrl}?code=${encodedData}`;
}

// Put a "try it" link on every example. It is a share link holding the example's init code and next point code.
function addTryItLinks() {
  // defaultValue is the code written in the HTML, even after a share link or the user has replaced it
  const defaultInitCode = document.getElementById('initializationMathJSCode').defaultValue;

  for (const example of document.querySelectorAll('pre.codeExample')) {
    // Examples without these spans are next point code only, and run with the default init code
    const initCode = example.querySelector('.exampleInitCode')?.textContent ?? defaultInitCode;
    const mainCode = (example.querySelector('.exampleMainCode') ?? example).textContent;

    const link = document.createElement('a');
    link.href = buildShareUrl({ initCode, mainCode });
    link.textContent = 'try it';
    example.before(link);
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    textArea.style.top = '-999999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    try {
      document.execCommand('copy');
      document.body.removeChild(textArea);
      return true;
    } catch (err) {
      document.body.removeChild(textArea);
      return false;
    }
  }
}

function loadSharedCode() {
  const urlParams = new URLSearchParams(window.location.search);
  const encodedCode = urlParams.get('code');

  if (encodedCode) {
    try {
      const shareData = JSON.parse(atob(encodedCode));

      if (shareData.initCode !== undefined) {
        document.getElementById('initializationMathJSCode').value = shareData.initCode;
      }

      if (shareData.mainCode !== undefined) {
        document.getElementById('nextVertexAndPointMathJSCode').value = shareData.mainCode;
      }

      if (shareData.sliders) {
        window.sharedSliderValues = shareData.sliders;
      }

      if (shareData.camera) {
        // Restore camera position and target
        if (shareData.camera.position) {
          camera.position.set(
            shareData.camera.position.x,
            shareData.camera.position.y,
            shareData.camera.position.z
          );
        }
        if (shareData.camera.target) {
          controls.target.set(
            shareData.camera.target.x,
            shareData.camera.target.y,
            shareData.camera.target.z
          );
        }
        controls.update();
        setCameraMode(shareData.camera.mode ?? 'perspective'); // older links don't have it
        cameraIsUsers = true;
      }

    } catch (error) {
      console.error('Error loading shared code:', error);
    }
  }
}

// Generate because the user clicked a button. Drops any pending or running slider-triggered generation, which would otherwise make generatePoints() ignore code edits.
function generateFromButton(clearPoints) {
  clearTimeout(generateAndDraw.regenerateTimeout);
  generateAndDraw.regenerateTimeout = null;
  generateAndDraw(clearPoints);
}

// Event listeners
document.getElementById('generateBtn').addEventListener('click', function() {
  generateFromButton(true);
});

document.getElementById('generateAddBtn').addEventListener('click', function() {
  generateFromButton(false);
});

document.getElementById('resetSlidersBtn').addEventListener('click', function() {
  resetAllSliders();
  updateResetButtonVisibility();
});

document.getElementById('stopBtn').addEventListener('click', function() {
  // Stop generation by incrementing the generation ID
  currentGenerationId++;
  plotPlayer.reset();
  if (plotPlayer.isPlaying()) soundControls.stop();
  // Hide the progress indicator
  toggleProgressIndicator(false);
  // Show generate buttons, hide stop button
  document.getElementById('generateBtn').style.visibility = 'visible';
  document.getElementById('generateAddBtn').style.visibility = 'visible';
  document.getElementById('stopBtn').style.display = 'none';
});

document.getElementById('shareBtn').addEventListener('click', async () => {
  const shareBtn = document.getElementById('shareBtn');
  const originalText = shareBtn.textContent;

  try {
    const shareUrl = generateShareableLink();
    const success = await copyToClipboard(shareUrl);

    if (success) {
      shareBtn.textContent = 'Link copied!';
      setTimeout(() => {
        shareBtn.textContent = originalText;
      }, 2000);
    } else {
      prompt('Copy this link to share:', shareUrl);
    }
  } catch (error) {
    console.error('Error generating share link:', error);
    shareBtn.textContent = 'Error';
    setTimeout(() => {
      shareBtn.textContent = originalText;
    }, 2000);
  }
});

document.getElementById('resetCameraBtn').addEventListener('click', () => {
  cameraTurnStart = null;
  moveCamera(plotIs3D ? CAMERA_POSITION_3D : FLAT_CAMERA_POSITION, CAMERA_TARGET);
});

document.getElementById('perspectiveCameraBtn').addEventListener('click', () => setCameraMode('perspective'));
document.getElementById('orthographicCameraBtn').addEventListener('click', () => setCameraMode('orthographic'));

document.getElementById('scaffolding-toggle').addEventListener('change', (event) => {
  toggleScaffolding(event.target.checked);
});

// Initialize everything
initThreeJS();
const soundControls = createSoundControls(document.getElementById('sound-controls'), name => currentRun?.scope[name]);
polarPlayer = createPolarPlayer({
  scene,
  getCamera: () => camera,
  canvas: renderer.domElement,
  controls: soundControls,
  getClouds: () => scene.children.filter(child => child instanceof THREE.Points).map(({ geometry, userData }) => ({
    positions: geometry.getAttribute('position').array.subarray(0, geometry.drawRange.count * 3),
    pitches: userData.pitches
  })),
  getTargets: () => math.matrix(targets).toArray().map(target => [0, 1, 2].map(k => target[k] ?? 0))  // targets can be 1D or 2D
});
plotPlayer = createPlotPlayer({
  scene,
  getCamera: () => camera,
  controls: soundControls,
  getCenter: polarPlayer.getCenter,
  draw: ({ positions, colors, pitches, alpha }) => drawPoints3D(positions, colors, pitches, alpha, plottedMeshes),
  startPlot: () => generateFromButton(true)
});
soundControls.players.sweep = polarPlayer;
soundControls.players.plotted = plotPlayer;
addTryItLinks();
loadSharedCode();
generateAndDraw();
updateResetButtonVisibility();
