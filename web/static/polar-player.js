// The polar player piano: swings a tracker bar around the plot and plays every point that it hits.
// See polar-score.js for when and how high each point is played, and polar-grains.js for the sound.
import * as THREE from '../lib/three/0.172.0/three.module.js';
import { getSweepFrame, buildScore, findTurn } from './polar-score.js';
import { createGrainRenderer, getMaxNoteSamples, getWantedNoteSamples } from './polar-grains.js';

const LOOKAHEAD_SECONDS = 0.3; // how far ahead sound is rendered, so that a busy page doesn't cause gaps
const TICK_MILLISECONDS = 50;
const CHUNK_SAMPLES = 2048;
const REBUILD_MILLISECONDS = 250; // while points are being generated, pick up the new ones at most this often
const LIT_SECONDS = 0.1; // how long a point stays lit up after it is hit
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const midiToName = midi => NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
const formatMilliseconds = seconds => Number((seconds * 1000).toPrecision(2)) + ' ms';

const SLIDERS = [
  // Logarithmic, from 2 to 1000 seconds
  { key: 'secondsPerSweep', label: 'Sweep time', min: Math.log10(2), max: 3, step: 0.01, start: Math.log10(12), toSetting: v => Math.round(10 ** v), format: v => v + ' s' },
  // Logarithmic, from about one sample (the shortest sound there is) to 100 ms
  { key: 'noteLength', label: 'Note length', min: Math.log10(0.00002), max: -1, step: 0.01, start: Math.log10(0.005), toSetting: v => 10 ** v, format: formatMilliseconds },
  { key: 'lowestNote', label: 'Lowest note', min: 24, max: 60, step: 1, start: 45, format: midiToName },
  { key: 'octaves', label: 'Octaves', min: 1, max: 7, step: 1, start: 4, format: v => v },
];

export function getDefaultSettings() {
  return { lowInCenter: true, ...Object.fromEntries(SLIDERS.map(({ key, start, toSetting = v => v }) => [key, toSetting(start)])) };
}

// Rounds off peaks instead of using a compressor, because a compressor turns everything else down after each loud moment.
// The filter takes out the constant offset that very short notes add up to.
export function createOutput(audioContext) {
  const output = audioContext.createGain();
  const filter = audioContext.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 20;
  const limiter = audioContext.createWaveShaper();
  const RANGE = 4;
  output.gain.value = 1 / RANGE; // the curve's input only goes from -1 to 1
  limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => Math.tanh((i / 2048 - 1) * RANGE));
  output.connect(filter).connect(limiter).connect(audioContext.destination);
  return output;
}

export function playChunk(audioContext, output, channels, startSample) {
  const buffer = audioContext.createBuffer(2, channels[0].length, audioContext.sampleRate);
  channels.forEach((samples, i) => buffer.copyToChannel(samples, i));
  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.connect(output);
  source.start(startSample / audioContext.sampleRate);
}

export function createPolarPlayer({ scene, container, getPositionArrays, getTargets }) {
  const settings = getDefaultSettings();
  let audioContext = null;
  let output = null;
  let timer = null; // set while playing
  let renderer = null;
  let frame = null;
  let score = null;
  let scoreIsStale = true;
  let scoreBuiltAt = -Infinity;
  let nextSample = 0;
  let chunks = []; // { time, turn, turnsPerSecond } of recent chunks, so that the bar can follow what is being heard
  const bar = createBar(scene);

  function rebuildScoreIfNeeded() {
    if (!scoreIsStale || performance.now() - scoreBuiltAt < REBUILD_MILLISECONDS) return;
    frame = getSweepFrame(getTargets());
    score = buildScore(getPositionArrays(), frame);
    scoreIsStale = false;
    scoreBuiltAt = performance.now();
    bar.setScore(frame, score);
    showNoteLengthLimit();
  }

  function renderAhead() {
    rebuildScoreIfNeeded();
    const sampleRate = audioContext.sampleRate;
    const now = audioContext.currentTime;
    if (nextSample < now * sampleRate) nextSample = Math.ceil((now + 0.02) * sampleRate); // the page was too busy to keep up: carry on from here
    while (nextSample < (now + LOOKAHEAD_SECONDS) * sampleRate) {
      chunks.push({ time: nextSample / sampleRate, turn: renderer.getTurn(), turnsPerSecond: 1 / settings.secondsPerSweep });
      playChunk(audioContext, output, renderer.render(score, settings, CHUNK_SAMPLES), nextSample);
      nextSample += CHUNK_SAMPLES;
    }
    chunks = chunks.filter(({ time }) => time > now - 1);
  }

  function play() {
    audioContext ??= new AudioContext();
    audioContext.resume();
    output = createOutput(audioContext);
    renderer = createGrainRenderer(audioContext.sampleRate);
    scoreBuiltAt = -Infinity;
    nextSample = Math.ceil((audioContext.currentTime + 0.1) * audioContext.sampleRate);
    chunks = [];
    timer = setInterval(renderAhead, TICK_MILLISECONDS);
    renderAhead();
    playButton.textContent = '■ Stop sound';
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    const oldOutput = output;
    oldOutput.gain.setTargetAtTime(0, audioContext.currentTime, 0.03);
    setTimeout(() => oldOutput.disconnect(), 300);
    bar.hide();
    playButton.textContent = '▶ Play as sound';
  }

  // Called on every animation frame
  function updateBar() {
    if (timer === null) return;
    const heardTime = audioContext.currentTime - (audioContext.outputLatency || 0);
    const chunk = chunks.findLast(({ time }) => time <= heardTime);
    if (!chunk) return;
    bar.show((chunk.turn + (heardTime - chunk.time) * chunk.turnsPerSecond) % 1, LIT_SECONDS * chunk.turnsPerSecond);
  }

  function showNoteLengthLimit() {
    if (!score || !audioContext) return;
    const { sampleRate } = audioContext;
    const maxSamples = getMaxNoteSamples(score, settings);
    limitMessage.textContent = getWantedNoteSamples(settings, sampleRate) > maxSamples
      ? `Too many notes per second for that note length, so notes are shortened to ${formatMilliseconds(maxSamples / sampleRate)}.`
      : '';
  }

  // ---- controls ----
  const playButton = document.createElement('button');
  playButton.id = 'playPolarBtn';
  playButton.textContent = '▶ Play as sound';
  playButton.title = 'Sweep a bar around the plot and play every point it hits';
  playButton.addEventListener('click', () => (timer === null ? play() : stop()));

  const limitMessage = document.createElement('div');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Sound settings';
  const sliders = document.createElement('div');
  sliders.className = 'polar-player-sliders';
  for (const { key, label, min, max, step, start, format, toSetting = v => v } of SLIDERS) {
    sliders.appendChild(createSlider(label, { min, max, step, start, format, toSetting }, value => {
      settings[key] = value;
      showNoteLengthLimit();
    }));
  }
  const flipLabel = document.createElement('label');
  const flip = document.createElement('input');
  flip.type = 'checkbox';
  flip.checked = settings.lowInCenter;
  flip.addEventListener('change', () => { settings.lowInCenter = flip.checked; });
  flipLabel.append(flip, ' Lowest note in the center');
  details.append(summary, sliders, limitMessage, flipLabel);
  container.append(playButton, details);

  return { plotChanged: () => { scoreIsStale = true; }, updateBar };
}

// These are separate from the createSlider() that MathJS code uses, because those generate all the points again when moved
function createSlider(label, { min, max, step, start, format, toSetting }, onChange) {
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
  return container;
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
  door.add(plane, outline);
  door.matrixAutoUpdate = false;

  const lit = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, color: 0xff3010, depthTest: false }));
  lit.frustumCulled = false;

  group.add(door, lit);
  scene.add(group);

  let score, center, axis, zero, quarter;

  function setScore(frame, newScore) {
    score = newScore;
    [center, axis, zero, quarter] = [frame.center, frame.axis, frame.zeroDirection, frame.quarterDirection].map(v => new THREE.Vector3(...v));
    lit.geometry.dispose();
    lit.geometry = new THREE.BufferGeometry();
    lit.geometry.setAttribute('position', new THREE.BufferAttribute(score.positions, 3));
  }

  function show(turn, litTurns) {
    const angle = turn * 2 * Math.PI;
    const direction = zero.clone().multiplyScalar(Math.cos(angle)).addScaledVector(quarter, Math.sin(angle));
    // Never quite zero, because a flat plot still needs a bar that can be seen
    const halfHeight = Math.max(score.halfHeight, score.radius * 0.05);
    door.matrix.makeBasis(
      direction.clone().multiplyScalar(score.radius),
      axis.clone().multiplyScalar(halfHeight),
      direction.clone().cross(axis)
    ).setPosition(center);
    door.matrixWorldNeedsUpdate = true;

    // The points are in the order that they are hit, so the ones just hit are next to each other
    const first = findTurn(score, turn - litTurns);
    lit.geometry.setDrawRange(first, findTurn(score, turn) - first);
    group.visible = score.radius > 0;
  }

  return { setScore, show, hide: () => { group.visible = false; } };
}
