// Turns a point cloud into a "score" for the polar player piano. No DOM, audio or Three.js in here.
//
// The tracker bar is a half-plane that hinges on an axis and swings around it, like a door. A point's angle around the
// axis says when it is played, and its distance from the axis says how high the note is. There are far too many points
// to play each one, so points are counted in cells (one angle step by one semitone) and a note starts wherever the bar runs into a cluster of them.

export const STEPS_PER_SWEEP = 120; // divisible by 2, 3, 4, 5, 6 and 8, so those symmetries repeat exactly
const SEMITONES_PER_OCTAVE = 12;
const EPSILON = 1e-6;

const add = (a, b) => a.map((x, i) => x + b[i]);
const subtract = (a, b) => a.map((x, i) => x - b[i]);
const scale = (a, k) => a.map(x => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(...a);
const normalize = a => scale(a, 1 / length(a));

// Chooses where the bar hinges: at the center of the targets, on the line through the first target. If all the targets
// are in one plane then the axis is perpendicular to that plane instead, so that a flat plot is swept like a clock face.
// Returns the center and three perpendicular unit vectors. The sweep starts at zeroDirection and moves toward quarterDirection.
export function getSweepFrame(targets) {
  const center = targets.length ? scale(targets.reduce(add), 1 / targets.length) : [0, 0, 0];
  const spokes = targets.map(target => subtract(target, center)).filter(spoke => length(spoke) > EPSILON);

  let axis = spokes.length ? normalize(spokes[0]) : [0, 0, 1];
  const normals = spokes.map(spoke => cross(axis, spoke));
  const normal = normals.find((n, i) => length(n) > EPSILON * length(spokes[i]));
  if (normal) {
    const planeNormal = normalize(normal);
    if (spokes.every(spoke => Math.abs(dot(planeNormal, spoke)) < EPSILON * length(spoke))) {
      axis = planeNormal[2] < 0 ? scale(planeNormal, -1) : planeNormal;
    }
  } else if (spokes.length) {
    // All the targets are on one line. Hinge across it, because around it there would be nothing to sweep.
    axis = normalize(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  }

  // Start the sweep at a target, so that the first beat falls on one
  const flatten = v => subtract(v, scale(axis, dot(v, axis)));
  const start = [...spokes, [1, 0, 0], [0, 1, 0]].map(flatten).find(v => length(v) > 0.01);
  const zeroDirection = normalize(start);
  return { center, axis, zeroDirection, quarterDirection: cross(axis, zeroDirection) };
}

// positionArrays: flat [x, y, z, x, y, z, ...] arrays.
// Returns the size of the bar, and steps: for each angle step, the notes that start there, as
//   semitone: 0 at the axis, up to octaves * 12 at the outer edge
//   strength: 0 to 1, how sharply the plot starts there
//   height:   -1 to 1, the average position along the axis
//   rank:     0 to 1, the fraction of all the notes that are stronger than this one
export function buildScore(positionArrays, frame, octaves) {
  const { center, axis, zeroDirection, quarterDirection } = frame;
  const steps = Array.from({ length: STEPS_PER_SWEEP }, () => []);

  // Cylindrical coordinates of each point: radius, angle step, height
  const pointsCount = positionArrays.reduce((sum, positions) => sum + positions.length / 3, 0);
  const radii = new Float32Array(pointsCount);
  const heights = new Float32Array(pointsCount);
  const angleSteps = new Uint8Array(pointsCount);
  let count = 0;
  let halfHeight = 0;
  for (const positions of positionArrays) {
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i] - center[0], y = positions[i + 1] - center[1], z = positions[i + 2] - center[2];
      const u = x * zeroDirection[0] + y * zeroDirection[1] + z * zeroDirection[2];
      const v = x * quarterDirection[0] + y * quarterDirection[1] + z * quarterDirection[2];
      const radius = Math.hypot(u, v);
      const height = x * axis[0] + y * axis[1] + z * axis[2];
      if (!Number.isFinite(radius) || !Number.isFinite(height)) continue;
      const turn = Math.atan2(v, u) / (2 * Math.PI) + 1;
      radii[count] = radius;
      heights[count] = height;
      angleSteps[count] = Math.round(turn * STEPS_PER_SWEEP) % STEPS_PER_SWEEP;
      halfHeight = Math.max(halfHeight, Math.abs(height));
      count++;
    }
  }
  if (count === 0) return { steps, radius: 0, halfHeight: 0 };

  // Leave out the farthest 0.1% of points, so that a few strays can't squash everything else into the low notes
  const sortedRadii = radii.slice(0, count).sort();
  const maxRadius = sortedRadii[Math.floor((count - 1) * 0.999)] || EPSILON;

  const topSemitone = Math.round(octaves * SEMITONES_PER_OCTAVE);
  const semitones = topSemitone + 1;
  const counts = new Float32Array(STEPS_PER_SWEEP * semitones);
  const heightSums = new Float32Array(counts.length);
  for (let i = 0; i < count; i++) {
    if (radii[i] > maxRadius * 1.0001) continue;
    const cell = angleSteps[i] * semitones + Math.min(topSemitone, Math.round(radii[i] / maxRadius * topSemitone));
    counts[cell]++;
    heightSums[cell] += heights[i];
  }

  // A note starts where the bar runs into something: where there are more points just ahead of it than just behind. Looking
  // for edges rather than for dense spots matters because some plots, like the default one, are equally dense all over
  // when seen along the axis. Dividing by the square root of the total discounts differences that are only random noise.
  const onsets = new Float32Array(counts.length);
  const countAt = (step, s) => counts[(step + STEPS_PER_SWEEP) % STEPS_PER_SWEEP * semitones + s];
  for (let step = 0; step < STEPS_PER_SWEEP; step++) {
    for (let s = 0; s < semitones; s++) {
      const ahead = countAt(step, s) + countAt(step + 1, s);
      const behind = countAt(step - 1, s) + countAt(step - 2, s);
      onsets[step * semitones + s] = Math.max(0, ahead - behind) / Math.sqrt(ahead + behind + 1);
    }
  }

  // Keep the sharpest step of each edge. The lowest semitone is at the axis itself, where there is no angle, so skip it.
  const notes = [];
  for (let step = 0; step < STEPS_PER_SWEEP; step++) {
    const before = (step + STEPS_PER_SWEEP - 1) % STEPS_PER_SWEEP, after = (step + 1) % STEPS_PER_SWEEP;
    for (let s = 1; s < semitones; s++) {
      const cell = step * semitones + s;
      const onset = onsets[cell];
      if (counts[cell] === 0 || onset < onsets[before * semitones + s] ||
          onset <= onsets[after * semitones + s]) continue;
      const height = halfHeight > 0 ? heightSums[cell] / counts[cell] / halfHeight : 0;
      notes.push({ step, semitone: s, onset, height });
    }
  }
  notes.sort((a, b) => b.onset - a.onset);
  notes.forEach(({ step, semitone, onset, height }, i) => {
    steps[step].push({ semitone, height, strength: onset / notes[0].onset, rank: i / notes.length });
  });
  return { steps, radius: maxRadius, halfHeight };
}
