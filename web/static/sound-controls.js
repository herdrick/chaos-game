// The controls for playing the plot as sound. There are two orders to play the points in, which share these controls:
//   'sweep':   in the order that a sweeping bar hits them, see polar-player.js
//   'plotted': in the order that they are plotted, see plot-player.js

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const midiToName = midi => NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
const formatMilliseconds = seconds => Number((seconds * 1000).toPrecision(2)) + ' ms';

// order: the slider is only for this order. start: its default, which can be different for each order.
const SLIDERS = [
  // Logarithmic, from 0.1 to 1000 seconds
  { key: 'secondsPerSweep', order: 'sweep', label: 'Sweep time', min: -1, max: 3, step: 0.01, start: Math.log10(12), toSetting: v => Number((10 ** v).toPrecision(2)), format: v => v + ' s' },
  // Logarithmic, from 1 to 100,000
  { key: 'pointsPerSecond', order: 'plotted', label: 'Points per second', min: 0, max: 5, step: 0.01, start: Math.log10(20), toSetting: v => Number((10 ** v).toPrecision(2)), format: v => v.toLocaleString() },
  // Logarithmic, from about one sample (the shortest sound there is) to 1 second
  { key: 'noteLength', label: 'Tone duration', min: Math.log10(0.00002), max: 0, step: 0.01, start: { sweep: Math.log10(0.005), plotted: Math.log10(0.15) }, toSetting: v => 10 ** v, format: formatMilliseconds },
  { key: 'lowestNote', label: 'Lowest note', min: 12, max: 108, step: 1, start: 45, format: midiToName },
  { key: 'octaves', label: 'Octaves', min: 1, max: 10, step: 1, start: 4, format: v => v },
  // How far from the center the range of octaves ends. Logarithmic. Its range and default follow the plot, see fitTo().
  { key: 'fitDistance', label: 'Range ends at distance', min: 1, max: 4, step: 0.01, start: Math.log10(500), toSetting: v => Number((10 ** v).toPrecision(3)), format: v => v },
  { key: 'volume', label: 'Volume', min: -40, max: 40, step: 1, start: { sweep: 0, plotted: 6 }, format: v => v + ' dB' },
];

// The players for both orders, each with play() and stop(), are added to `players` once they exist
export function createSoundControls(container) {
  const settings = { order: 'sweep', lowInCenter: true };
  const players = {};
  const sliders = {}; // key → { element, slider }
  const picked = new Set(); // keys of the sliders that the user has moved
  let fittedDistance = null;
  let isPlaying = false;

  function play() {
    isPlaying = true;
    playButton.textContent = '■ Stop sound';
    players[settings.order].play();
  }

  function stop() {
    if (!isPlaying) return;
    isPlaying = false;
    playButton.textContent = '▶ Play as sound';
    players[settings.order].stop();
  }

  const playButton = document.createElement('button');
  playButton.id = 'playSoundBtn';
  playButton.textContent = '▶ Play as sound';
  playButton.addEventListener('click', () => (isPlaying ? stop() : play()));

  const orderSelect = document.createElement('select');
  orderSelect.id = 'soundOrder';
  orderSelect.setAttribute('aria-label', 'Order to play the points in');
  orderSelect.autocomplete = 'off';
  orderSelect.append(new Option('with a sweeping bar', 'sweep'), new Option('as points are plotted', 'plotted'));
  orderSelect.addEventListener('change', () => {
    const wasPlaying = isPlaying;
    stop();
    settings.order = orderSelect.value;
    showOrder();
    if (wasPlaying) play();
  });

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Sound settings';
  const sliderContainer = document.createElement('div');
  sliderContainer.className = 'sound-sliders';
  for (const { key, label, min, max, step, start, format, toSetting = v => v } of SLIDERS) {
    sliders[key] = createSlider(label, { min, max, step, start: start[settings.order] ?? start, format, toSetting }, value => { settings[key] = value; });
    sliders[key].slider.on('slide', () => { // only when the user moves it
      picked.add(key);
      if (key === 'fitDistance') resetFitButton.style.visibility = 'visible';
    });
    sliderContainer.append(sliders[key].element);
  }

  // Shows the sliders of the current order, and moves the ones that the user hasn't touched to its defaults
  function showOrder() {
    for (const { key, order, start } of SLIDERS) {
      const { element, slider } = sliders[key];
      element.style.display = !order || order === settings.order ? '' : 'none';
      if (typeof start === 'object' && !picked.has(key)) slider.set(start[settings.order]);
    }
  }

  const resetFitButton = document.createElement('button');
  resetFitButton.textContent = 'Reset distance';
  resetFitButton.style.visibility = 'hidden';
  resetFitButton.addEventListener('click', () => {
    picked.delete('fitDistance');
    fitTo(fittedDistance);
    resetFitButton.style.visibility = 'hidden';
  });
  const flipLabel = document.createElement('label');
  const flip = document.createElement('input');
  flip.type = 'checkbox';
  flip.checked = settings.lowInCenter;
  flip.addEventListener('change', () => { settings.lowInCenter = flip.checked; });
  flipLabel.append(flip, ' Lowest note in the center ');

  details.append(summary, sliderContainer, flipLabel, resetFitButton);
  container.append(playButton, orderSelect, details);
  showOrder();

  // The range of octaves ends at this distance, until the user picks another one
  function fitTo(distance) {
    if (!distance) return;
    fittedDistance = distance;
    if (picked.has('fitDistance')) return;
    const middle = Math.log10(distance);
    sliders.fitDistance.slider.updateOptions({ range: { min: middle - 1.3, max: middle + 1.3 }, start: middle }); // 1/20 to 20 times
  }

  return { settings, players, details, fitTo, stop, isPlaying: () => isPlaying };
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
  return { element: container, slider: slider.noUiSlider };
}
