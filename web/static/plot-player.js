// Plays every point as it is plotted: one note per point, in the order that the chaos game visits them.
// A point's distance from the center says how high the note is, and where it is on the screen says how far left or right.
import * as THREE from '../lib/three/0.172.0/three.module.js';
import { createNoteMixer, midiToFrequency, RENDER_DELAY } from './polar-grains.js';
import { createSlider, playChunk, midiToName, formatMilliseconds } from './polar-player.js';

const LOOKAHEAD_SECONDS = 0.15; // how far ahead sound is rendered: enough for one chunk and one tick
const TICK_MILLISECONDS = 50;
const CHUNK_SAMPLES = 4096;
const LIT_SECONDS = 0.1; // how long a point stays lit up after it is plotted

// How many points are generated at a time. Few enough that generating them doesn't hold up the sound, and enough to
// tell from the first batch how far from the center the points of this plot are.
export const POINTS_PER_BATCH = 2000;

const SLIDERS = [
  // Logarithmic, from 1 to 100,000
  { key: 'pointsPerSecond', label: 'Points per second', min: 0, max: 5, step: 0.01, start: Math.log10(20), toSetting: v => Number((10 ** v).toPrecision(2)), format: v => v.toLocaleString() },
  // Logarithmic, from about one sample (the shortest sound there is) to 1 second
  { key: 'noteLength', label: 'Note length', min: Math.log10(0.00002), max: 0, step: 0.01, start: Math.log10(0.15), toSetting: v => 10 ** v, format: formatMilliseconds },
  { key: 'lowestNote', label: 'Lowest note', min: 12, max: 108, step: 1, start: 45, format: midiToName },
  { key: 'octaves', label: 'Octaves', min: 1, max: 10, step: 1, start: 4, format: v => v },
  // How far from the center the range of octaves ends. Logarithmic. Its range and default follow the plot, see fitToPoints().
  { key: 'fitDistance', label: 'Range ends at distance', min: 1, max: 4, step: 0.01, start: Math.log10(500), toSetting: v => Number((10 ** v).toPrecision(3)), format: v => v },
  { key: 'volume', label: 'Volume', min: -40, max: 40, step: 1, start: 6, format: v => v + ' dB' },
];

// getCenter: returns the [x, y, z] that distances are measured from
// draw: called with { positions, colors, alpha } when those points are heard
// onTurnedOn: called when the user turns this on, to start a new plot
export function createPlotPlayer({ scene, camera, container, getCenter, draw, onTurnedOn }) {
  const settings = { lowInCenter: true };
  let audioContext = null;
  let output = null;
  let timer = null; // set while turned on
  let mixer = null;
  let nextSample = 0;
  let phase = 1; // how far along we are from one note to the next, from 0 to 1
  let batches = []; // points waiting to be played: { positions, colors, alpha, next }, where next is the first one not played yet
  let played = []; // points that have been rendered as sound but may not have been heard yet: { time, position, color, alpha }
  let resolveWhen = null; // { isLast, resolve } of the generator that is waiting for its points to be played
  let isNewPlot = true;
  let isFitDistancePicked = false;
  const lit = createLitPoints(scene);

  const isOn = () => timer !== null;
  const countWaiting = () => batches.reduce((sum, batch) => sum + batch.positions.length - batch.next, 0);

  // Queues points to be played and drawn. The promise resolves when it is time for the next batch, or, for the last
  // batch, when everything has been heard.
  function play(positions, colors, alpha, isLast) {
    if (isNewPlot) fitToPoints(positions);
    isNewPlot = false;
    batches.push({ positions, colors, alpha, next: 0 });
    return new Promise(resolve => {
      resolveWhen = { isLast, resolve };
      resolveIfReady();
    });
  }

  function resolveIfReady() {
    if (!resolveWhen) return;
    const isReady = resolveWhen.isLast
      ? countWaiting() === 0 && played.length === 0
      : countWaiting() < POINTS_PER_BATCH / 2 + settings.pointsPerSecond * LOOKAHEAD_SECONDS;
    if (isReady) letGeneratorContinue();
  }

  function letGeneratorContinue() {
    resolveWhen?.resolve();
    resolveWhen = null;
  }

  // Forgets all points that haven't been drawn yet
  function reset() {
    batches = [];
    played = [];
    phase = 1;
    isNewPlot = true;
    lit.show([]);
    letGeneratorContinue();
  }

  function getDistance(position, center) {
    return Math.hypot(...[0, 1, 2].map(k => (position[k] ?? 0) - (center[k] ?? 0)));
  }

  // Until the user picks a distance, the range of octaves covers 95% of the points, like the polar player's
  function fitToPoints(positions) {
    if (isFitDistancePicked) return;
    const center = getCenter();
    const distances = positions.map(position => getDistance(position, center)).filter(Number.isFinite).sort((a, b) => a - b);
    const distance = distances[Math.floor((distances.length - 1) * 0.95)];
    if (!distance) return;
    const middle = Math.log10(distance);
    sliders.fitDistance.updateOptions({ range: { min: middle - 1.3, max: middle + 1.3 }, start: middle }); // 1/20 to 20 times
  }

  function addNotes(adder, amplitude) {
    const sampleRate = audioContext.sampleRate;
    const pointsPerSample = settings.pointsPerSecond / sampleRate;
    const lowestFrequency = midiToFrequency(settings.lowestNote);
    const center = getCenter();
    const screenRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).toArray();

    let sample = (1 - phase) / pointsPerSample;
    while (sample < CHUNK_SAMPLES && batches.length) {
      const batch = batches[0];
      const position = batch.positions[batch.next];
      const distance = getDistance(position, center);
      if (Number.isFinite(distance)) { // otherwise it isn't anywhere, so there is no pitch to play it at
        // 0 is the lowest note and 1 is the top of the range. Points beyond the fitted distance carry on past the range.
        const outward = distance / settings.fitDistance;
        const pitch = settings.lowInCenter ? outward : 1 - outward;
        const frequency = lowestFrequency * 2 ** (pitch * settings.octaves);
        const rightward = screenRight.reduce((sum, x, k) => sum + x * ((position[k] ?? 0) - (center[k] ?? 0)), 0) / settings.fitDistance;
        const pan = (Math.max(-1, Math.min(1, rightward)) + 1) * Math.PI / 4;
        adder.add(RENDER_DELAY + Math.floor(sample), 2 * Math.PI * frequency / sampleRate, amplitude * Math.SQRT2 * Math.cos(pan), amplitude * Math.SQRT2 * Math.sin(pan));
      }
      played.push({ time: (nextSample + RENDER_DELAY + sample) / sampleRate, position, color: batch.colors[batch.next], alpha: batch.alpha });
      batch.next++;
      if (batch.next === batch.positions.length) batches.shift();
      sample += 1 / pointsPerSample;
    }
    // When there are no points to play, the next one is played as soon as it is there
    phase = Math.min(1, 1 - (sample - CHUNK_SAMPLES) * pointsPerSample);
  }

  function renderAhead() {
    const sampleRate = audioContext.sampleRate;
    const now = audioContext.currentTime;
    if (nextSample < now * sampleRate) nextSample = Math.ceil((now + 0.02) * sampleRate); // the page was too busy to keep up: carry on from here
    while (nextSample < (now + LOOKAHEAD_SECONDS) * sampleRate) {
      playChunk(audioContext, output, mixer.mix(CHUNK_SAMPLES, settings, addNotes), nextSample);
      nextSample += CHUNK_SAMPLES;
    }
    resolveIfReady();
  }

  function drawPoints(points) {
    // Points from different batches can have a different alpha
    for (let first = 0, last; first < points.length; first = last) {
      last = first + 1;
      while (last < points.length && points[last].alpha === points[first].alpha) last++;
      const run = points.slice(first, last);
      draw({ positions: run.map(p => p.position), colors: run.map(p => p.color), alpha: run[0].alpha });
    }
  }

  let litPoints = [];

  // Called on every animation frame. Draws the points that have been heard since the last one.
  function update() {
    if (!isOn()) return;
    const heardTime = audioContext.currentTime - (audioContext.outputLatency || 0);
    let count = played.findIndex(({ time }) => time > heardTime);
    if (count === -1) count = played.length;
    const heard = played.splice(0, count);
    drawPoints(heard);
    litPoints = litPoints.concat(heard).filter(({ time }) => time > heardTime - LIT_SECONDS);
    lit.show(litPoints);
    resolveIfReady();
  }

  function turnOn() {
    audioContext ??= new AudioContext();
    audioContext.resume();
    output = audioContext.createGain();
    output.connect(audioContext.destination);
    mixer = createNoteMixer(audioContext.sampleRate);
    nextSample = Math.ceil((audioContext.currentTime + 0.1) * audioContext.sampleRate);
    timer = setInterval(renderAhead, TICK_MILLISECONDS);
    onTurnedOn();
  }

  // The points that were waiting are drawn at once, and the generator carries on without sound
  function turnOff() {
    clearInterval(timer);
    timer = null;
    output.disconnect();
    drawPoints(played);
    for (const { positions, colors, alpha, next } of batches) draw({ positions: positions.slice(next), colors: colors.slice(next), alpha });
    litPoints = [];
    reset();
  }

  // ---- controls ----
  const toggleLabel = document.createElement('label');
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.id = 'playWhilePlottingToggle';
  toggle.autocomplete = 'off'; // browsers would restore it after a reload, when sound can't start yet
  toggle.addEventListener('change', () => (toggle.checked ? turnOn() : turnOff()));
  toggleLabel.title = 'Slow the plotting down and play every point as it appears';
  toggleLabel.append(toggle, ' Play points as they\'re plotted');

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Plotting sound settings';
  const sliderContainer = document.createElement('div');
  sliderContainer.className = 'polar-player-sliders';
  const sliders = {};
  for (const { key, label, min, max, step, start, format, toSetting = v => v } of SLIDERS) {
    const { element, slider } = createSlider(label, { min, max, step, start, format, toSetting }, value => { settings[key] = value; });
    sliderContainer.append(element);
    sliders[key] = slider;
  }
  sliders.fitDistance.on('slide', () => { isFitDistancePicked = true; }); // only when the user moves it
  const flipLabel = document.createElement('label');
  const flip = document.createElement('input');
  flip.type = 'checkbox';
  flip.checked = settings.lowInCenter;
  flip.autocomplete = 'off';
  flip.addEventListener('change', () => { settings.lowInCenter = flip.checked; });
  flipLabel.append(flip, ' Lowest note in the center');
  details.append(summary, sliderContainer, flipLabel);
  container.append(toggleLabel, details);

  return { isOn, play, reset, update };
}

// The points that were just plotted, drawn bigger and in red
function createLitPoints(scene) {
  const group = new THREE.Group(); // in a group, so that clearing the plot's points leaves these alone
  const material = new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, color: 0xff3010, depthTest: false });
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  points.renderOrder = 1;
  group.add(points);
  scene.add(group);

  function show(litPoints) {
    group.visible = litPoints.length > 0;
    if (!group.visible) return;
    points.geometry.dispose();
    points.geometry = new THREE.BufferGeometry();
    const positions = Float32Array.from(litPoints.flatMap(({ position }) => [0, 1, 2].map(k => position[k] ?? 0)));
    points.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  }

  return { show };
}
