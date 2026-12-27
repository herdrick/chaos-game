// The polar player piano: swings a tracker bar around the plot and plays every point that it hits.
// See polar-score.js for when and how high each point is played, and polar-grains.js for the sound.
import * as THREE from '../lib/three/0.172.0/three.module.js';
import { getSweepFrame, buildScore, findTurn } from './polar-score.js';
import { createGrainRenderer, RENDER_DELAY } from './polar-grains.js';

const LOOKAHEAD_SECONDS = 0.15; // how far ahead sound is rendered: enough for one chunk and one tick
const TICK_MILLISECONDS = 50;
const CHUNK_SAMPLES = 4096;
const LIT_SECONDS = 0.1; // how long a point stays lit up after it is hit
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const midiToName = midi => NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
export const formatMilliseconds = seconds => Number((seconds * 1000).toPrecision(2)) + ' ms';

const SLIDERS = [
  // Logarithmic, from 0.1 to 1000 seconds
  { key: 'secondsPerSweep', label: 'Sweep time', min: -1, max: 3, step: 0.01, start: Math.log10(12), toSetting: v => Number((10 ** v).toPrecision(2)), format: v => v + ' s' },
  // Logarithmic, from about one sample (the shortest sound there is) to 1 second
  { key: 'noteLength', label: 'Note length', min: Math.log10(0.00002), max: 0, step: 0.01, start: Math.log10(0.005), toSetting: v => 10 ** v, format: formatMilliseconds },
  { key: 'lowestNote', label: 'Lowest note', min: 12, max: 108, step: 1, start: 45, format: midiToName },
  { key: 'octaves', label: 'Octaves', min: 1, max: 10, step: 1, start: 4, format: v => v },
  // How far from the center the range of octaves ends. Logarithmic. Its range and default follow the plot, see fitToPlot().
  { key: 'fitDistance', label: 'Range ends at distance', min: 1, max: 4, step: 0.01, start: Math.log10(500), toSetting: v => Number((10 ** v).toPrecision(3)), format: v => v },
  { key: 'volume', label: 'Volume', min: -40, max: 40, step: 1, start: 0, format: v => v + ' dB' },
];

export function getDefaultSettings() {
  return { lowInCenter: true, ...Object.fromEntries(SLIDERS.map(({ key, start, toSetting = v => v }) => [key, toSetting(start)])) };
}

export function playChunk(audioContext, output, channels, startSample) {
  const buffer = audioContext.createBuffer(2, channels[0].length, audioContext.sampleRate);
  channels.forEach((samples, i) => buffer.copyToChannel(samples, i));
  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.connect(output);
  source.start(startSample / audioContext.sampleRate);
}

export function createPolarPlayer({ scene, camera, canvas, container, getPositionArrays, getTargets, isCenterUsedElsewhere }) {
  const settings = getDefaultSettings();
  let audioContext = null;
  let output = null;
  let timer = null; // set while playing
  let renderer = null;
  let score = null;
  let scoreIsStale = true;
  let nextSample = 0;
  let chunks = []; // { time, turn, turnsPerSecond } of recent chunks, so that the bar can follow what is being heard
  let isFitDistancePicked = false;
  let movedCenter = null; // where the user dragged the center of the bar to, if they did
  const bar = createBar(scene);
  const centerHandle = createCenterHandle({ scene, camera, canvas, onDrag: center => {
    movedCenter = center;
    scoreIsStale = true;
    resetCenterButton.style.visibility = 'visible';
  } });

  function getFrame() {
    const frame = getSweepFrame(getTargets());
    return movedCenter ? { ...frame, center: movedCenter } : frame;
  }

  function rebuildScoreIfNeeded() {
    if (!scoreIsStale) return;
    const frame = getFrame();
    score = buildScore(getPositionArrays(), frame);
    scoreIsStale = false;
    bar.setScore(frame, score);
    fitToPlot();
  }

  // Until the user picks a distance, the range of octaves covers 95% of the points. That way it follows the plot closely,
  // but strays don't stretch it unless there are a lot of them.
  function fitToPlot() {
    if (isFitDistancePicked || score.distanceOf95Percent === 0) return;
    const middle = Math.log10(score.distanceOf95Percent);
    sliders.fitDistance.updateOptions({ range: { min: middle - 1.3, max: middle + 1.3 }, start: middle }); // 1/20 to 20 times
  }

  function renderAhead() {
    rebuildScoreIfNeeded();
    const sampleRate = audioContext.sampleRate;
    const now = audioContext.currentTime;
    if (nextSample < now * sampleRate) nextSample = Math.ceil((now + 0.02) * sampleRate); // the page was too busy to keep up: carry on from here
    while (nextSample < (now + LOOKAHEAD_SECONDS) * sampleRate) {
      chunks.push({ time: (nextSample + RENDER_DELAY) / sampleRate, turn: renderer.getTurn(), turnsPerSecond: 1 / settings.secondsPerSweep });
      playChunk(audioContext, output, renderer.render(score, settings, CHUNK_SAMPLES), nextSample);
      nextSample += CHUNK_SAMPLES;
    }
    chunks = chunks.filter(({ time }) => time > now - 1);
  }

  function play() {
    audioContext ??= new AudioContext();
    audioContext.resume();
    output = audioContext.createGain();
    output.connect(audioContext.destination);
    renderer = createGrainRenderer(audioContext.sampleRate);
    nextSample = Math.ceil((audioContext.currentTime + 0.1) * audioContext.sampleRate);
    chunks = [];
    timer = setInterval(renderAhead, TICK_MILLISECONDS);
    renderAhead();
    playButton.textContent = '■ Stop sound';
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    output.disconnect();
    bar.hide();
    playButton.textContent = '▶ Play as sound';
  }

  // Called on every animation frame
  function updateBar() {
    const isPlaying = timer !== null;
    const isHandleVisible = isPlaying || details.open || isCenterUsedElsewhere();
    centerHandle.update(isHandleVisible, isHandleVisible ? getFrame().center : null);
    if (isPlaying || details.open) rebuildScoreIfNeeded();
    if (!isPlaying) return;
    const heardTime = audioContext.currentTime - (audioContext.outputLatency || 0);
    const chunk = chunks.findLast(({ time }) => time <= heardTime);
    if (!chunk) return;
    bar.show(getFrame().center, settings.fitDistance, (chunk.turn + (heardTime - chunk.time) * chunk.turnsPerSecond) % 1, LIT_SECONDS * chunk.turnsPerSecond);
  }

  // ---- controls ----
  const playButton = document.createElement('button');
  playButton.id = 'playPolarBtn';
  playButton.textContent = '▶ Play as sound';
  playButton.title = 'Sweep a bar around the plot and play every point it hits';
  playButton.addEventListener('click', () => (timer === null ? play() : stop()));

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Sound settings';
  const sliders = {};
  const sliderContainer = document.createElement('div');
  sliderContainer.className = 'polar-player-sliders';
  for (const { key, label, min, max, step, start, format, toSetting = v => v } of SLIDERS) {
    const { element, slider } = createSlider(label, { min, max, step, start, format, toSetting }, value => { settings[key] = value; });
    sliderContainer.append(element);
    sliders[key] = slider;
  }
  const resetFitButton = document.createElement('button');
  resetFitButton.textContent = 'Reset distance';
  resetFitButton.style.visibility = 'hidden';
  resetFitButton.addEventListener('click', () => {
    isFitDistancePicked = false;
    fitToPlot();
    resetFitButton.style.visibility = 'hidden';
  });
  sliders.fitDistance.on('slide', () => { // only when the user moves it
    isFitDistancePicked = true;
    resetFitButton.style.visibility = 'visible';
  });
  const flipLabel = document.createElement('label');
  const flip = document.createElement('input');
  flip.type = 'checkbox';
  flip.checked = settings.lowInCenter;
  flip.addEventListener('change', () => { settings.lowInCenter = flip.checked; });
  flipLabel.append(flip, ' Lowest note in the center ');
  const centerHint = document.createElement('div');
  centerHint.textContent = 'Drag the orange dot in the plot to move the center of the bar. ';
  const resetCenterButton = document.createElement('button');
  resetCenterButton.textContent = 'Reset center';
  resetCenterButton.style.visibility = 'hidden'; // still takes up space, so that the plot doesn't shift during a drag
  resetCenterButton.addEventListener('click', () => {
    movedCenter = null;
    scoreIsStale = true;
    resetCenterButton.style.visibility = 'hidden';
  });
  centerHint.append(resetCenterButton);
  details.append(summary, sliderContainer, flipLabel, resetFitButton, centerHint);
  container.append(playButton, details);

  return { plotChanged: () => { scoreIsStale = true; }, updateBar, getCenter: () => getFrame().center };
}

// These are separate from the createSlider() that MathJS code uses, because those generate all the points again when moved
export function createSlider(label, { min, max, step, start, format, toSetting }, onChange) {
  const container = document.createElement('div');
  container.className = 'slider';
  const labelContainer = document.createElement('div');
  labelContainer.className = 'label-container';
  const labelElement = document.createElement('label');
  labelElement.textContent = label + ': ';
  const valueDisplay = document.createElement('span');
  valueDisplay.className = 'value-display';
  labelContainer.append(labelElement, valueDisplay);
  const slider = document.createElement('div');
  container.append(labelContainer, slider);

  noUiSlider.create(slider, { start, connect: true, range: { min, max }, step });
  slider.querySelector('.noUi-handle').setAttribute('aria-label', label);
  slider.noUiSlider.on('update', values => {
    const value = toSetting(parseFloat(values[0]));
    valueDisplay.textContent = format(value);
    onChange(value);
  });
  return { element: container, slider: slider.noUiSlider };
}

// The bar as seen in the plot. Points light up when it hits them.
function createBar(scene) {
  const group = new THREE.Group(); // in a group, so that clearing the plot's points leaves the lit points alone
  group.visible = false;

  // The half-plane, one unit wide and from -1 to 1 high. It is stretched to fit the plot.
  const corners = [[0, -1, 0], [1, -1, 0], [1, 1, 0], [0, 1, 0]].map(corner => new THREE.Vector3(...corner));
  const planeGeometry = new THREE.BufferGeometry().setFromPoints(corners).setIndex([0, 1, 2, 0, 2, 3]);
  const plane = new THREE.Mesh(planeGeometry, new THREE.MeshBasicMaterial({
    color: 0xffb347, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false
  }));
  const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color: 0xffb347 }));
  const door = new THREE.Group();
  // Where the range of octaves ends
  const fitLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0)]), new THREE.LineBasicMaterial({ color: 0x40e0ff }));
  door.add(plane, outline, fitLine);
  door.matrixAutoUpdate = false;

  const lit = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, color: 0xff3010, depthTest: false }));
  lit.frustumCulled = false;

  group.add(door, lit);
  scene.add(group);

  let score, axis, zero, quarter;

  function setScore(frame, newScore) {
    score = newScore;
    [axis, zero, quarter] = [frame.axis, frame.zeroDirection, frame.quarterDirection].map(v => new THREE.Vector3(...v));
    lit.geometry.dispose();
    lit.geometry = new THREE.BufferGeometry();
    lit.geometry.setAttribute('position', new THREE.BufferAttribute(score.positions, 3));
  }

  function show(center, fitDistance, turn, litTurns) {
    const angle = turn * 2 * Math.PI;
    const direction = zero.clone().multiplyScalar(Math.cos(angle)).addScaledVector(quarter, Math.sin(angle));
    // Never quite zero, because a flat plot still needs a bar that can be seen
    const halfHeight = Math.max(score.halfHeight, score.radius * 0.05);
    door.matrix.makeBasis(
      direction.clone().multiplyScalar(score.radius),
      axis.clone().multiplyScalar(halfHeight),
      direction.clone().cross(axis)
    ).setPosition(...center);
    door.matrixWorldNeedsUpdate = true;
    fitLine.position.x = fitDistance / score.radius;

    // The points are in the order that they are hit, so the ones just hit are next to each other
    const first = findTurn(score, turn - litTurns);
    lit.geometry.setDrawRange(first, findTurn(score, turn) - first);
    group.visible = score.radius > 0;
  }

  return { setScore, show, hide: () => { group.visible = false; } };
}

// A dot at the center of the bar that can be dragged. It moves in the plane that faces the camera.
function createCenterHandle({ scene, camera, canvas, onDrag }) {
  const GRAB_PIXELS = 16;
  const dot = new THREE.Sprite(new THREE.SpriteMaterial({ map: createDotTexture(), sizeAttenuation: false, depthTest: false }));
  dot.scale.setScalar(0.05);
  dot.renderOrder = 2; // on top of the bar and the lit points
  dot.visible = false;
  scene.add(dot);

  let grab = null; // while dragging: { pointerId, plane, offset }

  // The pointer's position, where -1 and 1 are the edges of the canvas
  function toScreen(event) {
    const box = canvas.getBoundingClientRect();
    return new THREE.Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2);
  }

  function isOverDot(event) {
    if (!dot.visible || event.target !== canvas) return false;
    const pointer = toScreen(event);
    const center = dot.position.clone().project(camera);
    return center.z < 1 && Math.hypot((pointer.x - center.x) * canvas.clientWidth, (pointer.y - center.y) * canvas.clientHeight) / 2 < GRAB_PIXELS;
  }

  function findOnPlane(event, plane) {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(toScreen(event), camera);
    return raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  }

  // Listening on the canvas's parent, in the capture phase, catches the press before it can start orbiting the camera
  canvas.parentElement.addEventListener('pointerdown', event => {
    if (event.button !== 0 || grab || !isOverDot(event)) return;
    event.stopPropagation();
    event.preventDefault();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), dot.position);
    grab = { pointerId: event.pointerId, plane, offset: dot.position.clone().sub(findOnPlane(event, plane)) };
    canvas.style.cursor = 'grabbing';
  }, { capture: true });

  window.addEventListener('pointermove', event => {
    if (!grab) {
      canvas.style.cursor = isOverDot(event) ? 'grab' : '';
    } else if (event.pointerId === grab.pointerId) {
      const position = findOnPlane(event, grab.plane);
      if (position) onDrag(position.add(grab.offset).toArray());
    }
  });

  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, event => {
      if (event.pointerId !== grab?.pointerId) return;
      grab = null;
      canvas.style.cursor = '';
    });
  }

  function update(visible, center) {
    dot.visible = visible;
    if (visible) dot.position.set(...center);
  }

  return { update };
}

function createDotTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  context.arc(32, 32, 26, 0, 2 * Math.PI);
  context.fillStyle = '#ff9020';
  context.fill();
  context.lineWidth = 6;
  context.strokeStyle = '#000';
  context.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
