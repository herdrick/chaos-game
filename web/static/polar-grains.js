// Renders a score to sound samples, one tiny tone ("grain") per point. No DOM, audio or Three.js in here.
// There can be tens of thousands of tones per second, far too many for an oscillator each, so they are summed directly.
//
// A tone is a sine wave that fades in and out smoothly (a Hann window). Short tones are added sample by sample. That
// would be too slow for long ones, so those are added as spectra, see createSpectralAdder().
import { findTurn } from './polar-score.js';

const TONE_AMPLITUDE = 0.07; // at a volume of 0 dB
const LONGEST_DIRECT_TONE = 512; // samples

// Sound comes out this many samples later than the turn it belongs to, because spectra spread a little before a tone starts
export const RENDER_DELAY = 4096;

// The pitch, in Hz, for a point at this distance from the center. Points beyond the end of the range carry on past it.
export function getPitch(distance, { lowestPitch, octaves, pitchRangeDistance, lowestPitchInCenter }) {
  const outward = distance / pitchRangeDistance;
  return lowestPitch * 2 ** ((lowestPitchInCenter ? outward : 1 - outward) * octaves);
}

// Adds tones up into one chunk of samples after another
export function createToneMixer(sampleRate) {
  let tails = [new Float32Array(0), new Float32Array(0)]; // the parts of tones that carry on into the next chunk

  // Returns the left and right samples of the next chunk. addTones is called with an adder and the amplitude of a tone.
  function mix(chunkSamples, settings, addTones) {
    const toneSamples = Math.max(1, Math.round(settings.toneDuration * sampleRate));
    const length = Math.max(RENDER_DELAY + chunkSamples + toneSamples + RENDER_DELAY, tails[0].length);
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    left.set(tails[0]);
    right.set(tails[1]);

    const amplitude = TONE_AMPLITUDE * 10 ** (settings.volume / 20);
    const adder = toneSamples <= LONGEST_DIRECT_TONE
      ? createDirectAdder(left, right, toneSamples)
      : createSpectralAdder(left, right, toneSamples);
    addTones(adder, amplitude);
    adder.finish();

    tails = [left.slice(chunkSamples), right.slice(chunkSamples)];
    return [left.subarray(0, chunkSamples), right.subarray(0, chunkSamples)];
  }

  return { mix };
}

export function createGrainRenderer(sampleRate) {
  const mixer = createToneMixer(sampleRate);
  let turn = 0;

  // Returns the left and right samples of the next chunk
  function render(score, liveSettings, chunkSamples) {
    const settings = { ...liveSettings }; // read once per chunk instead of once per tone
    return mixer.mix(chunkSamples, settings, (adder, amplitude) => addTones(score, settings, chunkSamples, adder, amplitude));
  }

  function addTones(score, settings, chunkSamples, adder, amplitude) {
    const samplesPerTurn = settings.sweepDuration * sampleRate;
    let samplesDone = 0;
    while (samplesDone < chunkSamples) {
      // Up to the end of the chunk or the end of the sweep, whichever comes first
      const endTurn = Math.min(1, turn + (chunkSamples - samplesDone) / samplesPerTurn);
      const last = endTurn === 1 ? score.count : findTurn(score, endTurn);
      for (let i = findTurn(score, turn); i < last; i++) {
        const start = Math.min(chunkSamples - 1, Math.round(samplesDone + (score.turns[i] - turn) * samplesPerTurn));
        const pitch = Number.isNaN(score.pitches[i]) ? getPitch(score.distances[i], settings) : score.pitches[i];
        if (pitch === 0) continue; // silent
        const pan = (score.heights[i] + 1) * Math.PI / 4;
        adder.add(RENDER_DELAY + start, 2 * Math.PI * pitch / sampleRate, amplitude * Math.SQRT2 * Math.cos(pan), amplitude * Math.SQRT2 * Math.sin(pan));
      }
      if (endTurn === 1) {
        samplesDone += (1 - turn) * samplesPerTurn;
        turn = 0;
      } else {
        samplesDone = chunkSamples;
        turn = endTurn;
      }
    }
  }

  return { render, getTurn: () => turn };
}

// The wave peaks in the middle of the tone, so that even a tone of a single sample is heard, as a click. The sines are
// stepped by rotation, because Math.cos() is slower.
export function createDirectAdder(left, right, toneSamples) {
  const middle = toneSamples / 2 - 0.5;
  const fade = 2 * Math.PI / toneSamples;
  const envelope = Float64Array.from({ length: toneSamples }, (_, i) => 0.5 + 0.5 * Math.cos((i - middle) * fade));

  function add(start, radiansPerSample, leftAmplitude, rightAmplitude) {
    let wave = Math.cos(-middle * radiansPerSample), waveSin = Math.sin(-middle * radiansPerSample);
    const stepCos = Math.cos(radiansPerSample), stepSin = Math.sin(radiansPerSample);
    for (let i = 0; i < toneSamples; i++) {
      const value = wave * envelope[i];
      left[start + i] += value * leftAmplitude;
      right[start + i] += value * rightAmplitude;
      const nextWave = wave * stepCos - waveSin * stepSin;
      waveSin = waveSin * stepCos + wave * stepSin;
      wave = nextWave;
    }
  }

  return { add, finish() {} };
}

// Long tones are cut into 16 to 32 overlapping frames that fade into each other. Within one frame a tone is a steady sine
// wave, and the spectrum of that is almost entirely in a few bins around its frequency. So a tone only has to be added to
// those bins, and at the end one inverse Fourier transform per frame turns all the tones into samples at once. This way a
// one-second tone takes no more work than a short one.
export function createSpectralAdder(left, right, toneSamples) {
  const BINS_PER_TONE = 12;
  const hop = Math.min(RENDER_DELAY, 2 ** Math.floor(Math.log2(toneSamples / 16)));
  const size = hop * 2;
  const mask = size - 1;
  const frames = new Map(); // frame number → { leftRe, leftIm, rightRe, rightIm }. Frame f is centered on sample f * hop.
  const middle = toneSamples / 2 - 0.5;
  const kernel = new Float64Array(BINS_PER_TONE);

  function getFrame(number) {
    let frame = frames.get(number);
    if (!frame) {
      frame = { leftRe: new Float64Array(size), leftIm: new Float64Array(size), rightRe: new Float64Array(size), rightIm: new Float64Array(size) };
      frames.set(number, frame);
    }
    return frame;
  }

  function add(start, radiansPerSample, leftAmplitude, rightAmplitude) {
    // The spectrum of a steady wave that fades in and out over one frame, near the wave's own frequency
    let position = radiansPerSample * size / (2 * Math.PI); // the frequency, in bins
    if (Math.abs(position - Math.round(position)) < 1e-6) position += 2e-6; // avoids 0 / 0 below
    const firstBin = Math.floor(position) - BINS_PER_TONE / 2 + 1;
    const scale = 0.5 * Math.sin(Math.PI * position) / Math.PI;
    for (let k = 0; k < BINS_PER_TONE; k++) {
      const offset = position - (firstBin + k);
      kernel[k] = scale / (offset * (1 - offset * offset));
    }

    const center = start + middle;
    const last = Math.floor((center + toneSamples / 2) / hop);
    for (let number = Math.ceil((center - toneSamples / 2) / hop); number <= last; number++) {
      const fromCenter = number * hop - center;
      const envelope = 0.5 + 0.5 * Math.cos(2 * Math.PI * fromCenter / toneSamples);
      const re = envelope * Math.cos(radiansPerSample * fromCenter), im = envelope * Math.sin(radiansPerSample * fromCenter);
      const leftRe = leftAmplitude * re, leftIm = leftAmplitude * im, rightRe = rightAmplitude * re, rightIm = rightAmplitude * im;
      const frame = getFrame(number);
      for (let k = 0; k < BINS_PER_TONE; k++) {
        const bin = (firstBin + k) & mask;
        frame.leftRe[bin] += leftRe * kernel[k];
        frame.leftIm[bin] += leftIm * kernel[k];
        frame.rightRe[bin] += rightRe * kernel[k];
        frame.rightIm[bin] += rightIm * kernel[k];
      }
    }
  }

  function finish() {
    const transform = getInverseTransform(size);
    const re = new Float64Array(size), im = new Float64Array(size);
    for (const [number, { leftRe, leftIm, rightRe, rightIm }] of frames) {
      // Only the real parts of both results are wanted, so both channels fit in one transform: left as the real part and
      // right as the imaginary part
      for (let bin = 0; bin < size; bin++) {
        const mirror = (size - bin) & mask;
        re[bin] = (leftRe[bin] + leftRe[mirror] - rightIm[bin] + rightIm[mirror]) / 2;
        im[bin] = (leftIm[bin] - leftIm[mirror] + rightRe[bin] + rightRe[mirror]) / 2;
      }
      transform(re, im);
      const offset = number * hop - hop;
      for (let i = 0; i < size; i++) {
        left[offset + i] += re[i];
        right[offset + i] += im[i];
      }
    }
  }

  return { add, finish };
}

const inverseTransforms = new Map();

// An inverse fast Fourier transform (radix 2, in place, without dividing by the size)
function getInverseTransform(size) {
  if (!inverseTransforms.has(size)) {
    const bits = Math.log2(size);
    const reversed = Uint32Array.from({ length: size }, (_, i) => {
      let result = 0;
      for (let bit = 0; bit < bits; bit++) result |= ((i >> bit) & 1) << (bits - 1 - bit);
      return result;
    });
    const cosines = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos(2 * Math.PI * i / size));
    const sines = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin(2 * Math.PI * i / size));

    inverseTransforms.set(size, (re, im) => {
      for (let i = 0; i < size; i++) {
        const j = reversed[i];
        if (j > i) {
          [re[i], re[j]] = [re[j], re[i]];
          [im[i], im[j]] = [im[j], im[i]];
        }
      }
      for (let half = 1; half < size; half *= 2) {
        const stride = size / (half * 2);
        for (let block = 0; block < size; block += half * 2) {
          for (let k = 0; k < half; k++) {
            const a = block + k, b = a + half;
            const cos = cosines[k * stride], sin = sines[k * stride];
            const bRe = re[b] * cos - im[b] * sin, bIm = re[b] * sin + im[b] * cos;
            re[b] = re[a] - bRe;
            im[b] = im[a] - bIm;
            re[a] += bRe;
            im[a] += bIm;
          }
        }
      }
    });
  }
  return inverseTransforms.get(size);
}
