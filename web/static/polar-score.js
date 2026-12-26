// Turns a point cloud into a "score" for the polar player piano. No DOM, audio or Three.js in here.
//
// The tracker bar is a half-plane that hinges on an axis and swings around it, like a door. A point's angle around the
// axis says when it is played, and its distance from the axis says how high the note is. Every point is one note.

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
// Returns the size of the bar and, for every point in the order that the bar hits them:
//   turns:     when it is hit, from 0 to 1 sweep
//   distances: from the axis, where 1 is the outer edge of the bar
//   heights:   along the axis, from -1 to 1
//   positions: flat [x, y, z, ...]
export function buildScore(positionArrays, { center, axis, zeroDirection, quarterDirection }) {
  const maxCount = positionArrays.reduce((sum, positions) => sum + positions.length / 3, 0);
  const unsorted = { turns: new Float64Array(maxCount), radii: new Float32Array(maxCount), heights: new Float32Array(maxCount), positions: new Float32Array(maxCount * 3) };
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
      unsorted.turns[count] = (Math.atan2(v, u) / (2 * Math.PI) + 1) % 1;
      unsorted.radii[count] = radius;
      unsorted.heights[count] = height;
      unsorted.positions.set([positions[i], positions[i + 1], positions[i + 2]], count * 3);
      halfHeight = Math.max(halfHeight, Math.abs(height));
      count++;
    }
  }

  // The bar reaches all but the farthest 0.1% of points, so that a few strays can't squash everything else into the low
  // notes. The strays are still played, at pitches beyond the usual range.
  const radius = count ? unsorted.radii.slice(0, count).sort()[Math.floor((count - 1) * 0.999)] : 0;

  // Sort by turn. Packing the turn and the index into one number is much faster than sorting with a comparison function.
  const INDEX_RANGE = 2 ** 23;
  const keys = new Float64Array(count);
  for (let i = 0; i < count; i++) keys[i] = Math.floor(unsorted.turns[i] * 2 ** 30) * INDEX_RANGE + i;
  keys.sort();

  const score = { count, radius, halfHeight, turns: new Float64Array(count), distances: new Float32Array(count), heights: new Float32Array(count), positions: new Float32Array(count * 3) };
  for (let i = 0; i < count; i++) {
    const from = keys[i] % INDEX_RANGE;
    score.turns[i] = unsorted.turns[from];
    score.distances[i] = radius > 0 ? unsorted.radii[from] / radius : 0;
    score.heights[i] = halfHeight > 0 ? unsorted.heights[from] / halfHeight : 0;
    for (let k = 0; k < 3; k++) score.positions[i * 3 + k] = unsorted.positions[from * 3 + k];
  }
  return score;
}

// The index of the first point that is hit at or after this turn
export function findTurn(score, turn) {
  let low = 0, high = score.count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (score.turns[middle] < turn) low = middle + 1; else high = middle;
  }
  return low;
}
