// The polar player piano: swings a tracker bar around the plot and plays the points it passes over.
// See polar-score.js for how points become notes.
import * as THREE from '../lib/three/0.172.0/three.module.js';
import { getSweepFrame, buildScore, STEPS_PER_SWEEP } from './polar-score.js';

const LOOKAHEAD_SECONDS = 0.3; // how far ahead notes are handed to the audio system, so that a busy page doesn't cause gaps
const TICK_MILLISECONDS = 50;
const REBUILD_MILLISECONDS = 250; // while points are being generated, listen to the new ones at most this often
const MAX_NOTES_PER_STEP = 12;
const MARKER_SECONDS = 0.4;
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const midiToName = midi => NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
const midiToFrequency = midi => 440 * 2 ** ((midi - 69) / 12);

const SLIDERS = [
  { key: 'secondsPerSweep', label: 'Sweep time', min: 2, max: 60, step: 1, start: 12, format: v => v + ' s' },
  { key: 'noteLength', label: 'Note length', min: 0.1, max: 3, step: 0.1, start: 0.8, format: v => v.toFixed(1) + ' s' },
  { key: 'lowestNote', label: 'Lowest note', min: 24, max: 60, step: 1, start: 45, format: midiToName },
  { key: 'octaves', label: 'Octaves', min: 1, max: 6, step: 1, start: 4, format: v => v },
  { key: 'threshold', label: 'Threshold', min: 0, max: 99, step: 1, start: 85, format: v => v + '%' },
];

export function getDefaultSettings() {
  return { lowInCenter: true, ...Object.fromEntries(SLIDERS.map(({ key, start }) => [key, start])) };
}

// The notes of one step that make it over the threshold, strongest first
export function getAudibleNotes(score, step, settings) {
  return score.steps[step].filter(note => note.rank < 1 - settings.threshold / 100).slice(0, MAX_NOTES_PER_STEP);
}

// Everything goes through a compressor, so that dense chords don't distort
export function createOutput(audioContext) {
  const output = audioContext.createGain();
  output.gain.value = 1;
  const compressor = audioContext.createDynamicsCompressor();
  output.connect(compressor).connect(audioContext.destination);
  return output;
}

const waves = new WeakMap();
function getWave(audioContext) {
  if (!waves.has(audioContext)) {
    const harmonics = new Float32Array([0, 1, 0.45, 0.2, 0.12, 0.05]);
    waves.set(audioContext, audioContext.createPeriodicWave(new Float32Array(harmonics.length), harmonics));
  }
  return waves.get(audioContext);
}

export function playNote(audioContext, output, note, time, settings) {
  const semitone = settings.lowInCenter ? note.semitone : settings.octaves * 12 - note.semitone;
  const frequency = midiToFrequency(settings.lowestNote + semitone);

  const oscillator = audioContext.createOscillator();
  oscillator.setPeriodicWave(getWave(audioContext));
  oscillator.frequency.value = frequency;

  // Struck like a piano string: a quick attack, then a fade. High notes sound louder than low ones, so turn them down.
  const loudness = 0.25 * note.strength * Math.min(1.5, (220 / frequency) ** 0.4);
  const envelope = audioContext.createGain();
  envelope.gain.setValueAtTime(0, time);
  envelope.gain.linearRampToValueAtTime(loudness, time + 0.005);
  envelope.gain.setTargetAtTime(0, time + 0.005, settings.noteLength / 5);

  const panner = audioContext.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, note.height)) * 0.8;

  oscillator.connect(envelope).connect(panner).connect(output);
  oscillator.start(time);
  oscillator.stop(time + 0.005 + settings.noteLength * 1.4);
}

export function createPolarPlayer({ scene, container, getPositionArrays, getTargets }) {
  const settings = getDefaultSettings();
  let audioContext = null;
  let output = null;
  let timer = null; // set while playing
  let frame = null;
  let score = null;
  let scoreIsStale = true;
  let scoreBuiltAt = -Infinity;
  let nextStep = 0;
  let nextStepTime = 0;
  let scheduledSteps = []; // { step, time, notes }, so that the bar can follow what is being heard
  const bar = createBar(scene);

  function rebuildScoreIfNeeded() {
    if (!scoreIsStale || performance.now() - scoreBuiltAt < REBUILD_MILLISECONDS) return;
    frame = getSweepFrame(getTargets());
    score = buildScore(getPositionArrays(), frame, settings.octaves);
    scoreIsStale = false;
    scoreBuiltAt = performance.now();
  }

  function scheduleNotes() {
    rebuildScoreIfNeeded();
    const now = audioContext.currentTime;
    if (nextStepTime < now) nextStepTime = now + 0.02; // the page was too busy to keep up: carry on from here
    while (nextStepTime < now + LOOKAHEAD_SECONDS) {
      const step = nextStep % STEPS_PER_SWEEP;
      const notes = getAudibleNotes(score, step, settings);
      notes.forEach(note => playNote(audioContext, output, note, nextStepTime, settings));
      scheduledSteps.push({ step: nextStep, time: nextStepTime, notes });
      nextStep++;
      nextStepTime += settings.secondsPerSweep / STEPS_PER_SWEEP;
    }
    scheduledSteps = scheduledSteps.filter(({ time }) => time > now - MARKER_SECONDS - 1);
  }

  function play() {
    audioContext ??= new AudioContext();
    audioContext.resume();
    output = createOutput(audioContext);
    scoreBuiltAt = -Infinity;
    nextStep = 0;
    nextStepTime = audioContext.currentTime + 0.1;
    scheduledSteps = [];
    timer = setInterval(scheduleNotes, TICK_MILLISECONDS);
    scheduleNotes();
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
    const current = scheduledSteps.findLast(({ time }) => time <= heardTime);
    if (!current) return;
    const next = scheduledSteps[scheduledSteps.indexOf(current) + 1];
    const progress = next ? (heardTime - current.time) / (next.time - current.time) : 0;
    const recentNotes = scheduledSteps
      .filter(({ time }) => time <= heardTime && time > heardTime - MARKER_SECONDS)
      .flatMap(({ step, time, notes }) => notes.map(note => ({ ...note, step, fade: 1 - (heardTime - time) / MARKER_SECONDS })));
    bar.show(frame, score, current.step + progress, recentNotes, settings.octaves);
  }

  // ---- controls ----
  const playButton = document.createElement('button');
  playButton.id = 'playPolarBtn';
  playButton.textContent = '▶ Play as sound';
  playButton.title = 'Sweep a bar around the plot and play the points it passes over';
  playButton.addEventListener('click', () => (timer === null ? play() : stop()));

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Sound settings';
  const sliders = document.createElement('div');
  sliders.className = 'polar-player-sliders';
  for (const { key, label, min, max, step, start, format } of SLIDERS) {
    sliders.appendChild(createSlider(label, { min, max, step, start, format }, value => {
      settings[key] = value;
      if (key === 'octaves') scoreIsStale = true;
    }));
  }
  const flipLabel = document.createElement('label');
  const flip = document.createElement('input');
  flip.type = 'checkbox';
  flip.checked = settings.lowInCenter;
  flip.addEventListener('change', () => { settings.lowInCenter = flip.checked; });
  flipLabel.append(flip, ' Lowest note in the center');
  details.append(summary, sliders, flipLabel);
  container.append(playButton, details);

  return { plotChanged: () => { scoreIsStale = true; }, updateBar };
}

// These are separate from the createSlider() that MathJS code uses, because those generate all the points again when moved
function createSlider(label, { min, max, step, start, format }, onChange) {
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
    const value = parseFloat(values[0]);
    valueDisplay.textContent = format(value);
    onChange(value);
  });
  return container;
}

// The bar as seen in the plot, with a marker on it for each note that is sounding
function createBar(scene) {
  const MAX_MARKERS = 200;
  const group = new THREE.Group(); // in a group, so that clearing the plot's points leaves the markers alone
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

  const markerGeometry = new THREE.BufferGeometry();
  markerGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 3), 3));
  markerGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 4), 4));
  const markers = new THREE.Points(markerGeometry, new THREE.PointsMaterial({
    size: 11, sizeAttenuation: false, vertexColors: true, transparent: true, depthTest: false
  }));
  markers.frustumCulled = false;
  markers.renderOrder = 1; // on top of the bar

  group.add(door, markers);
  scene.add(group);

  function show(frame, score, step, notes, octaves) {
    const center = new THREE.Vector3(...frame.center);
    const axis = new THREE.Vector3(...frame.axis);
    const zero = new THREE.Vector3(...frame.zeroDirection);
    const quarter = new THREE.Vector3(...frame.quarterDirection);
    const directionAt = s => {
      const angle = s / STEPS_PER_SWEEP * 2 * Math.PI;
      return zero.clone().multiplyScalar(Math.cos(angle)).addScaledVector(quarter, Math.sin(angle));
    };

    const direction = directionAt(step);
    // Never quite zero, because a flat plot still needs a bar that can be seen
    const halfHeight = Math.max(score.halfHeight, score.radius * 0.05);
    door.matrix.makeBasis(
      direction.clone().multiplyScalar(score.radius),
      axis.clone().multiplyScalar(halfHeight),
      direction.clone().cross(axis)
    ).setPosition(center);
    door.matrixWorldNeedsUpdate = true;

    const shown = notes.slice(-MAX_MARKERS);
    shown.forEach((note, i) => {
      const position = center.clone()
        .addScaledVector(directionAt(note.step), note.semitone / (octaves * 12) * score.radius)
        .addScaledVector(axis, note.height * score.halfHeight);
      markerGeometry.attributes.position.setXYZ(i, position.x, position.y, position.z);
      markerGeometry.attributes.color.setXYZW(i, 1, 0.3, 0.1, note.fade);
    });
    markerGeometry.attributes.position.needsUpdate = true;
    markerGeometry.attributes.color.needsUpdate = true;
    markerGeometry.setDrawRange(0, shown.length);
    group.visible = score.radius > 0;
  }

  return { show, hide: () => { group.visible = false; } };
}
