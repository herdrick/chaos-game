// The play buttons and the sound settings. There is no sound unless the user's code calls createPlayButton(). The settings
// are variables in the user's code too. A button plays the points in one of two orders:
//   'plotted': in the order that they are plotted, see plot-player.js
//   'sweep':   in the order that a sweeping bar hits them, see polar-player.js

const ORDERS = ['plotted', 'sweep'];

// getVariable: returns the value of a variable in the user's code, or undefined
export function createSoundControls(container, getVariable) {
  const players = {}; // the players for both orders, each with play() and stop(), are added once they exist
  const buttons = new Map(); // label → { button, order }
  let playing = null; // the label of the button that is playing
  let order = null; // the order that is playing, or was last
  let fittedDistance = 500;

  const read = (name, defaultValue) => {
    const value = getVariable(name);
    return value === undefined ? defaultValue : Number(value);
  };

  // Read every time they are used, so that changes are heard right away
  const settings = {
    get pointsPerSecond() { return read('pointsPerSecond', 20); },
    get sweepDuration() { return read('sweepDuration', 12); }, // seconds
    get toneDuration() { return read('toneDuration', order === 'sweep' ? 0.005 : 0.15); }, // seconds
    get lowestPitch() { return read('lowestPitch', 110); }, // Hz
    get octaves() { return read('octaves', 4); },
    get pitchRangeDistance() { return read('pitchRangeDistance', fittedDistance); }, // how far from the center the range of octaves ends
    get lowestPitchInCenter() { return Boolean(read('lowestPitchInCenter', true)); },
    get volume() { return read('volume', order === 'sweep' ? 0 : 6); }, // dB
  };

  function play(label) {
    stop();
    playing = label;
    order = buttons.get(label).order;
    showState();
    players[order].play();
  }

  function stop() {
    if (playing === null) return;
    playing = null;
    showState();
    players[order].stop();
  }

  function showState() {
    for (const [label, { button }] of buttons) button.textContent = label === playing ? '■ Stop sound' : `▶ ${label}`;
    container.style.display = buttons.size ? '' : 'none';
  }

  // This is createPlayButton() in the user's code, which runs again for every plot
  function addPlayButton(label = 'Play', order = 'plotted') {
    if (!ORDERS.includes(order)) throw new Error(`createPlayButton() can't play in the order "${order}". It has to be "plotted" or "sweep"`);
    if (buttons.has(label)) return;
    const button = document.createElement('button');
    button.className = 'playSoundBtn';
    button.addEventListener('click', () => (playing === label ? stop() : play(label)));
    container.insertBefore(button, container.querySelector(':scope > :not(button)'));
    buttons.set(label, { button, order });
    showState();
  }

  function removePlayButtons() {
    for (const { button } of buttons.values()) button.remove();
    buttons.clear();
    showState();
  }

  // Called when the user's code has made its buttons, which may no longer include the one that is playing
  function stopIfButtonIsGone() {
    if (playing !== null && buttons.get(playing)?.order !== order) stop();
  }

  showState();
  return {
    settings, players, container, stop, addPlayButton, removePlayButtons, stopIfButtonIsGone,
    isPlaying: () => playing !== null,
    fitTo: distance => { if (distance) fittedDistance = distance; } // where the range of octaves ends, unless the user's code says so
  };
}

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// "A4" → 440. This is noteToHz() in the user's code.
export function noteToHz(note) {
  const match = /^([A-G])([#♯b♭]?)(-?\d+)$/i.exec(note);
  if (!match) throw new Error(`noteToHz() doesn't know the note "${note}". Examples of notes: "A2", "C#4", "Bb3"`);
  const [, letter, accidental, octave] = match;
  const shift = accidental === '' ? 0 : '#♯'.includes(accidental) ? 1 : -1;
  return 440 * 2 ** ((SEMITONES[letter.toUpperCase()] + shift - 9) / 12 + Number(octave) - 4);
}
