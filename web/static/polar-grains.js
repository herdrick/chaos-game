// Renders a score to sound samples, one tiny note ("grain") per point. No DOM, audio or Three.js in here.
// There can be tens of thousands of notes per second, far too many for an oscillator each, so they are summed directly.
import { findTurn } from './polar-score.js';

const LOUDNESS = 0.2; // root mean square, when notes overlap
const MAX_NOTE_AMPLITUDE = 0.8;
const MAX_SAMPLES_PER_SECOND = 5e7; // summed over all notes. Beyond this a typical computer might not keep up.

export const midiToFrequency = midi => 440 * 2 ** ((midi - 69) / 12);

// How long notes can be, in samples, and still be rendered in time
export function getMaxNoteSamples(score, settings) {
  const notesPerSecond = Math.max(1, score.count / settings.secondsPerSweep);
  return Math.max(1, Math.floor(MAX_SAMPLES_PER_SECOND / notesPerSecond));
}

// The note length that was asked for, in whole samples
export function getWantedNoteSamples(settings, sampleRate) {
  return Math.max(1, Math.round(settings.noteLength * sampleRate));
}

export function createGrainRenderer(sampleRate) {
  let turn = 0;
  let tails = [new Float32Array(0), new Float32Array(0)]; // the parts of notes that carry on into the next chunk

  // Returns the left and right samples of the next chunk
  function render(score, settings, chunkSamples) {
    const noteSamples = Math.min(getWantedNoteSamples(settings, sampleRate), getMaxNoteSamples(score, settings));
    const length = Math.max(chunkSamples + noteSamples, tails[0].length);
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    left.set(tails[0]);
    right.set(tails[1]);

    // Unrelated notes add up like noise does: with the square root of how many overlap. 0.1875 is the mean square of one note.
    const overlap = score.count / settings.secondsPerSweep * noteSamples / sampleRate;
    const amplitude = Math.min(MAX_NOTE_AMPLITUDE, LOUDNESS / Math.sqrt(overlap * 0.1875 || 1));
    const lowestFrequency = midiToFrequency(settings.lowestNote);

    const samplesPerTurn = settings.secondsPerSweep * sampleRate;
    let samplesDone = 0;
    while (samplesDone < chunkSamples) {
      // Up to the end of the chunk or the end of the sweep, whichever comes first
      const endTurn = Math.min(1, turn + (chunkSamples - samplesDone) / samplesPerTurn);
      const last = endTurn === 1 ? score.count : findTurn(score, endTurn);
      for (let i = findTurn(score, turn); i < last; i++) {
        const start = Math.min(chunkSamples - 1, Math.round(samplesDone + (score.turns[i] - turn) * samplesPerTurn));
        const distance = settings.lowInCenter ? score.distances[i] : 1 - score.distances[i];
        const frequency = lowestFrequency * 2 ** (distance * settings.octaves);
        if (frequency >= sampleRate / 2) continue; // can't be represented, let alone heard
        const pan = (score.heights[i] * 0.8 + 1) * Math.PI / 4;
        addNote(left, right, start, noteSamples, 2 * Math.PI * frequency / sampleRate, amplitude * Math.SQRT2 * Math.cos(pan), amplitude * Math.SQRT2 * Math.sin(pan));
      }
      if (endTurn === 1) {
        samplesDone += (1 - turn) * samplesPerTurn;
        turn = 0;
      } else {
        samplesDone = chunkSamples;
        turn = endTurn;
      }
    }

    tails = [left.slice(chunkSamples), right.slice(chunkSamples)];
    return [left.subarray(0, chunkSamples), right.subarray(0, chunkSamples)];
  }

  return { render, getTurn: () => turn };
}

// A sine wave that fades in and out smoothly (a Hann window). The wave peaks in the middle of the note, so that even a
// note of a single sample is heard, as a click. The sines are stepped by rotation, because Math.sin() is slower.
function addNote(left, right, start, samples, radiansPerSample, leftAmplitude, rightAmplitude) {
  const middle = samples / 2 - 0.5;
  const fade = 2 * Math.PI / samples;
  let wave = Math.cos(-middle * radiansPerSample), waveSin = Math.sin(-middle * radiansPerSample);
  let window = Math.cos(-middle * fade), windowSin = Math.sin(-middle * fade);
  const waveStepCos = Math.cos(radiansPerSample), waveStepSin = Math.sin(radiansPerSample);
  const fadeStepCos = Math.cos(fade), fadeStepSin = Math.sin(fade);
  for (let i = start; i < start + samples; i++) {
    const value = wave * (0.5 + 0.5 * window);
    left[i] += value * leftAmplitude;
    right[i] += value * rightAmplitude;
    const nextWave = wave * waveStepCos - waveSin * waveStepSin;
    waveSin = waveSin * waveStepCos + wave * waveStepSin;
    wave = nextWave;
    const nextWindow = window * fadeStepCos - windowSin * fadeStepSin;
    windowSin = windowSin * fadeStepCos + window * fadeStepSin;
    window = nextWindow;
  }
}
