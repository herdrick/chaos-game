import { create, all } from 'https://cdn.jsdelivr.net/npm/mathjs@15/+esm';

import * as THREE from '../lib/three/0.172.0/three.module.js';
import { OrbitControls } from '../lib/three/0.172.0/examples/jsm/controls/OrbitControls.js';
import * as PointsOnNSphere from './points-on-n-sphere.js?v=d6db03bb';
import { createSoundControls } from './sound-controls.js';
import { createPolarPlayer } from './polar-player.js';
import { createPlotPlayer, POINTS_PER_BATCH } from './plot-player.js';
// we can't import noUiSlider in this way. ChatGPT: "noUiSlider’s distribution has been stuck in UMD-only for years — it never added a proper ESM export"

const math = create(all);

// Three.js scene variables
let scene, camera, renderer, controls;
let pointsGeometry, pointsMaterial, pointsMesh;
let targetMeshes = [];
let targets = [];
let initialCameraPosition, initialCameraTarget;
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

// Initialize Three.js scene
function initThreeJS() {
  const container = document.getElementById('threejs-container');

  // Scene setup
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a2e);

  // Camera setup
  camera = new THREE.PerspectiveCamera(75, container.offsetWidth / container.offsetHeight, 0.1, 10000);
  camera.position.set(100, 300, 800);
  camera.up.set(0, 0, 1); // Set Z as the up direction for mathematical-style visualization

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

  controls.target.set(0, 0, 0);

  // Store initial camera position and target for reset functionality
  initialCameraPosition = camera.position.clone();
  initialCameraTarget = controls.target.clone();

  // Add coordinate axes helper
  axesHelper = new THREE.AxesHelper(SPHERE_RADIUS + 50);
  scene.add(axesHelper);

  // Handle window resize
  window.addEventListener('resize', onWindowResize);

  animate();
}

function onWindowResize() {
  const container = document.getElementById('threejs-container');
  camera.aspect = container.offsetWidth / container.offsetHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(container.offsetWidth, container.offsetHeight);
}

function toggleScaffolding(visible) {
  axesHelper.visible = visible;
  targetMeshes.forEach(mesh => {
    mesh.visible = visible;
  });
}

function animate() {
  requestAnimationFrame(animate);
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
    ...sliderOptions  // this can contain 'step' in which case it overrides the above value of 0.01 (or whatever the user wrongly specifies)
  });
  sliderInstances.set(label, slider.noUiSlider);

  const sliderDisplayPrecision = slider.noUiSlider.options.step ? Math.max(0, Math.ceil(-Math.log10(Math.abs(slider.noUiSlider.options.step)))) : 2;

  // Check for value from Share link and update if exists
  if (window.sharedSliderValues && window.sharedSliderValues[label] !== undefined) {
    slider.noUiSlider.set(window.sharedSliderValues[label]);
  }

  slidersValuesCache.set(label, slider.noUiSlider.get());
  valueDisplay.innerHTML = '<big>' + parseFloat(defaultValue).toFixed(sliderDisplayPrecision) + '</big>';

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
        clearTimeout(generateAndDraw.regenerateTimeout);
        generateAndDraw.regenerateTimeout = setTimeout(() => generateAndDraw(false), 200);
      }
    }
  });

  return container;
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

function handleMathJSExpressionsError(error) {
  const errorDiv = document.getElementById('errorMessage');
  errorDiv.innerHTML = `<span>${error.name}: ${error.message}.<br/><br/><i>for details, enable debug mode and try again</i></span>`;
  throw error;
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
  for (let i = 0; i < targets.size()[0]; i++) {
    const geometry = new THREE.SphereGeometry(4);
    const material = new THREE.MeshPhongMaterial({ color: 0x4285F4 });
    const vertexMesh = new THREE.Mesh(geometry, material);
    vertexMesh.position.set(targets.get([i, 0]), targets.get([i, 1]), targets.get([i, 2]));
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

function highlightErrorCharacter(expression, error) {
  let highlightedExpression = expression;
  const charMatch = error.message.match(/\(char (\d+)\)/);
  if (charMatch) {
    const charPos = parseInt(charMatch[1]) - 1;
    if (charPos === expression.length) {
      highlightedExpression = expression +
        '<span class="error-highlight"> </span>';
    } else {
      highlightedExpression = expression.slice(0, charPos) +
        '<span class="error-highlight">' +
        expression[charPos] +
        '</span>' +
        expression.slice(charPos + 1);
    }
  }
  return highlightedExpression;
}

let currentGenerationId = 0;
function generatePoints(debugMode, consumePoints) {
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
    updateResetButtonVisibility();
    generateAndDraw.lastInitCode = initializationMathJSCodeString;
    generateAndDraw.lastCode = nextVertexAndPointMathJSCodeString;
  }

  const initializationMathJSCodeLines = initializationMathJSCodeString.split('\n');
  const initializationCompiledExpressions = debugMode ? null : (() => { try { return math.compile(initializationMathJSCodeString); } catch (error) { handleMathJSExpressionsError(error); } })()

  const nextVertexAndPointMathJSCodeLines = nextVertexAndPointMathJSCodeString.split('\n');
  const compiledExpressions = debugMode ? null : (() => { try { return math.compile(nextVertexAndPointMathJSCodeString); } catch (error) { handleMathJSExpressionsError(error); } })();

  let currentStep = 0;

  const scope = {
    math: math,
    currentPoint: getRandomVisiblePoint(),  // the default init code currently overrides this.
    currentPointColor: math.matrix([255, 255, 255]),
    hasKey: hasKey,
    write: writeToDOM,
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
  if (initializationMathJSCodeString.trim()) {
    if (!debugMode) {
      try {
        initializationCompiledExpressions.evaluate(scope);
      } catch (error) { handleMathJSExpressionsError(error); }
    } else {
      for (const [index, expression] of initializationMathJSCodeLines.entries()) {
        if (expression.trim()) {
          try {
            math.evaluate(expression, scope);
          } catch (error) {
            const errorDiv = document.getElementById('errorMessage');
            const highlightedExpression = highlightErrorCharacter(expression, error);
            errorDiv.innerHTML = `
              <span>Error in initialization code at line ${index+1}:</span>
              <pre class="error-message">${highlightedExpression}</pre>
              <span>${error.name}: ${error.message}</span>
              <pre class="error-stack">${error.stack}</pre>`;
            throw error;
          }
        }
      }
    }
  }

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
  targets = scope['targetPoints'];
  createTargetMeshes();
  scope['targetPointsLength'] = targets.size()[0];

  const steps = scope.pointsCount;
  const defaultAlphaValue = scope.opacity;

  return new Promise((resolve, reject) => {
    function generateChunk() {
      if (generationId !== currentGenerationId) {
        reject(new Error('Generation cancelled'));
        return;
      }
      const pointsPositions = [];
      const pointsRawColors = [];
      const endStep = Math.min(currentStep + (plotPlayer.isPlaying() ? POINTS_PER_BATCH : CHUNK_SIZE), steps);
      for (let i = currentStep; i < endStep; i++) {
        let currentPointArray = null;
        writeToDOMCurrentOutput = [];
        showStuff = (VERBOSE && (firstTime || (i % 1000000 == 0)));
        if (showStuff) {
          console.log("i:", i);
          console.log("currentPoint:", scope.currentPoint);
        }
        currentPointArray = scope.currentPoint.toArray();
        const rawColor = scope.nextPointColor !== undefined ? scope.nextPointColor : scope.currentPointColor; // point color remains set across iterations by default
        pointsPositions.push(currentPointArray);
        pointsRawColors.push(rawColor);


        let resultSet = null;
        if (!debugMode) {
          try {
            resultSet = compiledExpressions.evaluate(scope);
          } catch (error) { handleMathJSExpressionsError(error); }
        } else {
          for (const [index, expression] of nextVertexAndPointMathJSCodeLines.entries()) {
            try {
              math.evaluate(expression, scope);
            } catch (error) {
              const errorDiv = document.getElementById('errorMessage');
              const highlightedExpression = highlightErrorCharacter(expression, error);
              errorDiv.innerHTML = `
                <span>Error in the 'Code to calculate the next point' at line ${index+1}:</span>
                <pre class="error-message">${highlightedExpression}</pre>
                <span>${error.name}: ${error.message}</span>
                <pre class="error-stack">${error.stack}</pre>`;
              throw error;
            }
          }
        }
        if (showStuff) {
          console.log("resultSet:", resultSet);
        }

        // Update currentPoint from nextPoint for next iteration
        if (scope.nextPoint !== undefined) {
          scope.currentPoint = scope.nextPoint;
          scope.nextPoint = undefined;
        }

        // MathJS users can change scope.targetPoints. If so we need to update scope.targetPointsLength. Note that this is the only good reason to have a global 'targets' variable.
        if (scope.targetPoints !== targets) {
             targets = scope.targetPoints;
             scope.targetPointsLength = targets.size()[0]
        }
        if (scope.nextPointColor !== undefined) {
          scope.currentPointColor = scope.nextPointColor;
          scope.nextPointColor = undefined;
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
          setTimeout(generateChunk, 0);
        } else {
          resolve();
        }
      };
      // When the points are played as sound, this is a promise to wait for
      const consumed = consumePoints(currentStep / steps, pointsPositions, pointsRawColors, defaultAlphaValue);
      if (consumed) consumed.then(goOn); else goOn();
    }

    generateChunk();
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
function drawPoints3D(pointsPositions, pointsColors, defaultAlpha, growingMeshes = null) {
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
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(pointsPositions[i]);
  }

  // Build one mesh per group key
  for (const [key, group] of groups) {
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
      appendPositions(growingMeshes.get(key), positions);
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
  const debugMode = document.getElementById('debugMode').checked;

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

    try {
      // TODO: consider putting the progress indicator thing in drawPoints3D() to simplify this call to generatePoints()
      await generatePoints(debugMode, (progress, pointsPositions, pointsRawColors, defaultAlphaValue) => {
        if (plotPlayer.isPlaying()) {
          toggleProgressIndicator(false); // this can go on for an hour, and the points can be seen to appear
          return plotPlayer.addPoints(pointsPositions, pointsRawColors, defaultAlphaValue, progress === 1);
        }
        document.getElementById('progress-indicator').textContent =
          `Generating points... ${Math.round(progress * 100)}%`;
        drawPoints3D(pointsPositions, pointsRawColors, defaultAlphaValue);
      });

      toggleProgressIndicator(false);
    } catch (error) {
      if (error.message !== 'Generation cancelled') {
        toggleProgressIndicator(false);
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

  const shareData = {
    initCode: initCode,
    mainCode: mainCode,
    sliders: Object.fromEntries(slidersValuesCache),
    camera: {
      position: {
        x: camera.position.x,
        y: camera.position.y,
        z: camera.position.z
      },
      target: {
        x: controls.target.x,
        y: controls.target.y,
        z: controls.target.z
      }
    }
  };

  const baseUrl = window.location.origin + window.location.pathname;
  return baseUrl + encodeShareData(shareData);
}

function encodeShareData(shareData) {
  return `?code=${encodeURIComponent(btoa(JSON.stringify(shareData)))}`;
}

// Examples with separate code for both panes get a link that opens them, like a Share link
function linkExamples() {
  for (const link of document.querySelectorAll('.openExample')) {
    const example = link.closest('.codeBlock');
    link.href = encodeShareData({
      initCode: example.querySelector('.initializationExample').textContent.trim(),
      mainCode: example.querySelector('.nextPointExample').textContent.trim()
    });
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
  camera.position.copy(initialCameraPosition);
  controls.target.copy(initialCameraTarget);
  controls.update();
});

document.getElementById('scaffolding-toggle').addEventListener('change', (event) => {
  toggleScaffolding(event.target.checked);
});

// Initialize everything
initThreeJS();
const soundControls = createSoundControls(document.getElementById('sound-controls'));
polarPlayer = createPolarPlayer({
  scene,
  getCamera: () => camera,
  canvas: renderer.domElement,
  controls: soundControls,
  getPositionArrays: () => scene.children.filter(child => child instanceof THREE.Points).map(({ geometry }) => geometry.getAttribute('position').array.subarray(0, geometry.drawRange.count * 3)),
  getTargets: () => math.matrix(targets).toArray()
});
plotPlayer = createPlotPlayer({
  scene,
  getCamera: () => camera,
  controls: soundControls,
  getCenter: polarPlayer.getCenter,
  draw: ({ positions, colors, alpha }) => drawPoints3D(positions, colors, alpha, plottedMeshes),
  startPlot: () => generateFromButton(true)
});
soundControls.players.sweep = polarPlayer;
soundControls.players.plotted = plotPlayer;
linkExamples();
loadSharedCode();
generateAndDraw();
updateResetButtonVisibility();
