// Plays every point as it is plotted: one tone per point, in the order that the chaos game visits them.
// A point's distance from the center says how high the tone is, and where it is on the screen says how far left or right.
import * as THREE from '../lib/three/0.172.0/three.module.js';
import { createToneMixer, getPitch, RENDER_DELAY } from './polar-grains.js';
import { playChunk } from './polar-player.js';

const LOOKAHEAD_SECONDS = 0.15; // how far ahead sound is rendered: enough for one chunk and one tick
const TICK_MILLISECONDS = 50;
const CHUNK_SAMPLES = 4096;
const LIT_SECONDS = 0.1; // how long a point stays lit up after it is plotted

// How many points are generated at a time. Few enough that generating them doesn't hold up the sound, and enough to
// tell from the first batch how far from the center the points of this plot are.
export const POINTS_PER_BATCH = 2000;

// getCenter: returns the [x, y, z] that distances are measured from
// draw: called with { positions, colors, pitches, alpha } when those points are heard
// startPlot: called to start a new plot when the user presses play
export function createPlotPlayer({ scene, getCamera, controls, getCenter, draw, startPlot }) {
  const { settings } = controls;
  let audioContext = null;
  let output = null;
  let timer = null; // set while playing
  let mixer = null;
  let nextSample = 0;
  let phase = 1; // how far along we are from one tone to the next, from 0 to 1
  let batches = []; // points waiting to be played: { positions, colors, pitches, alpha, next }, where next is the first one not played yet
  let played = []; // points that have been rendered as sound but may not have been heard yet: { time, position, color, pitch, alpha }
  let lastToneTime = 0;
  let resolveWhen = null; // { isLast, resolve } of the generator that is waiting for its points to be played
  let isNewPlot = true;
  const lit = createLitPoints(scene);

  const isPlaying = () => timer !== null;
  const countWaiting = () => batches.reduce((sum, batch) => sum + batch.positions.length - batch.next, 0);

  // Queues points to be played and drawn. A pitch is undefined unless the user's code has set it. The promise resolves when it is time for the next batch, or, for the last
  // batch, when everything has been heard.
  function addPoints(positions, colors, pitches, alpha, isLast) {
    if (isNewPlot) fitToPoints(positions);
    isNewPlot = false;
    batches.push({ positions, colors, pitches, alpha, next: 0 });
    return new Promise(resolve => {
      resolveWhen = { isLast, resolve };
      resolveIfReady();
    });
  }

  function resolveIfReady() {
    if (!resolveWhen) return;
    const isReady = resolveWhen.isLast
      ? countWaiting() === 0 && played.length === 0 && audioContext.currentTime > lastToneTime + settings.toneDuration
      : countWaiting() < POINTS_PER_BATCH / 2 + settings.pointsPerSecond * LOOKAHEAD_SECONDS;
    if (!isReady) return;
    if (resolveWhen.isLast) controls.stop(); else letGeneratorContinue();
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

  // The range of octaves covers 95% of the points, like the polar player's
  function fitToPoints(positions) {
    const center = getCenter();
    const distances = positions.map(position => getDistance(position, center)).filter(Number.isFinite).sort((a, b) => a - b);
    controls.fitTo(distances[Math.floor((distances.length - 1) * 0.95)]);
  }

  function addTones(adder, amplitude) {
    const settings = { ...controls.settings }; // read once per chunk instead of once per tone
    const sampleRate = audioContext.sampleRate;
    const pointsPerSample = settings.pointsPerSecond / sampleRate;
    const center = getCenter();
    const screenRight = new THREE.Vector3().setFromMatrixColumn(getCamera().matrixWorld, 0).toArray();

    let sample = (1 - phase) / pointsPerSample;
    while (sample < CHUNK_SAMPLES && batches.length) {
      const batch = batches[0];
      const position = batch.positions[batch.next];
      const distance = getDistance(position, center);
      const pitch = batch.pitches[batch.next] ?? getPitch(distance, settings);
      if (Number.isFinite(distance) && pitch !== 0) { // otherwise it isn't anywhere, or it is silent
        const rightward = screenRight.reduce((sum, x, k) => sum + x * ((position[k] ?? 0) - (center[k] ?? 0)), 0) / settings.pitchRangeDistance;
        const pan = (Math.max(-1, Math.min(1, rightward)) + 1) * Math.PI / 4;
        adder.add(RENDER_DELAY + Math.floor(sample), 2 * Math.PI * pitch / sampleRate, amplitude * Math.SQRT2 * Math.cos(pan), amplitude * Math.SQRT2 * Math.sin(pan));
      }
      lastToneTime = (nextSample + RENDER_DELAY + sample) / sampleRate;
      played.push({ time: lastToneTime, position, color: batch.colors[batch.next], pitch: batch.pitches[batch.next], alpha: batch.alpha });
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
      playChunk(audioContext, output, mixer.mix(CHUNK_SAMPLES, settings, addTones), nextSample);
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
      draw({ positions: run.map(p => p.position), colors: run.map(p => p.color), pitches: run.map(p => p.pitch), alpha: run[0].alpha });
    }
  }

  let litPoints = [];

  // Called on every animation frame. Draws the points that have been heard since the last one.
  function update() {
    if (!isPlaying()) return;
    const heardTime = audioContext.currentTime - (audioContext.outputLatency || 0);
    let count = played.findIndex(({ time }) => time > heardTime);
    if (count === -1) count = played.length;
    const heard = played.splice(0, count);
    drawPoints(heard);
    litPoints = litPoints.concat(heard).filter(({ time }) => time > heardTime - LIT_SECONDS);
    lit.show(litPoints);
    resolveIfReady();
  }

  function play() {
    audioContext ??= new AudioContext();
    audioContext.resume();
    output = audioContext.createGain();
    output.connect(audioContext.destination);
    mixer = createToneMixer(audioContext.sampleRate);
    nextSample = Math.ceil((audioContext.currentTime + 0.1) * audioContext.sampleRate);
    timer = setInterval(renderAhead, TICK_MILLISECONDS);
    startPlot();
  }

  // The points that were waiting are drawn at once, and the generator carries on without sound
  function stop() {
    clearInterval(timer);
    timer = null;
    output.disconnect();
    drawPoints(played);
    for (const { positions, colors, pitches, alpha, next } of batches) draw({ positions: positions.slice(next), colors: colors.slice(next), pitches: pitches.slice(next), alpha });
    litPoints = [];
    reset();
  }

  return { play, stop, isPlaying, addPoints, reset, update };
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
