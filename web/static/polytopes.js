// ----- example usage -----
// const verts3 = regularPolytopesVertices(3); // tetra, cube, octa, + icosa, dodeca
// const verts4 = regularPolytopesVertices(4); // 5-cell, tesseract, 16-cell, + 24-cell
// const verts7 = regularPolytopesVertices(7); // simplex, 7-cube, 7-orthoplex


/**
 * Return vertices for a convex regular polytope with given dimension and vertex count.
 * - If such a regular polytope does not exist, returns false.
 * - Coordinates are centered and unscaled (consistent within each polytope).
 *
 * Families covered:
 *   ∀ n ≥ 1:   simplex (n+1), hypercube (2^n), cross-polytope (2n)
 *   n = 2:     regular m-gon for any m ≥ 3
 *   n = 3:     + icosahedron (12), dodecahedron (20)
 *   n = 4:     + 24-cell (24)
 */
export function regularPolytopeVertices(n, V) {

  // ---------- helpers ----------
  const range = (k) => [...Array(k).keys()];

  // Regular simplex in R^n via Householder (exactly regular for any n)
  function simplex(n) {
    // console.log("simplex()...");
    const m = n + 1;
    const a = new Array(m).fill(1);
    const aNorm = Math.sqrt(m);
    const v = a.slice(); v[0] += aNorm;
    const vDotV = v.reduce((s, x) => s + x * x, 0);

    const applyH = (x) => {
      const vDotX = v.reduce((s, vi, i) => s + vi * x[i], 0);
      const factor = (2 * vDotX) / vDotV;
      return x.map((xi, i) => xi - factor * v[i]);
    };

    // standard basis in R^{n+1}, reflect, drop first coord → R^n
    const e = range(m).map(i => {
      const v = new Array(m).fill(0); v[i] = 1; return v;
    });
    return e.map(vec => applyH(vec).slice(1));
  }

  // n-cube: all ±1 corners
  function hypercube(n) {
    // console.log("hypercube()...");
    const verts = [];
    const total = 1 << n;
    for (let mask = 0; mask < total; mask++) {
      const v = new Array(n);
      for (let j = 0; j < n; j++) v[j] = (mask & (1 << j)) ? 1 : -1;
      verts.push(v);
    }
    return verts;
  }

  // n-orthoplex (cross polytope): ±e_i
  function cross(n) {
    // console.log("cross()...");
    const verts = [];
    for (let i = 0; i < n; i++) {
      const vp = new Array(n).fill(0); vp[i] = 1;
      const vn = new Array(n).fill(0); vn[i] = -1;
      verts.push(vp, vn);
    }
    return verts;
  }

  // 2D: regular m-gon (any m ≥ 3) on unit circle, centered at origin
  function regular2DPolygon(m) {
    // console.log("regular 2d polygon...");
    const verts = [];
    for (let k = 0; k < m; k++) {
      const theta = (2 * Math.PI * k) / m;
      verts.push([Math.cos(theta), Math.sin(theta)]);
    }
    return verts;
  }

  // 3D extras
  function icosahedron() {
    // console.log("       icosahedron!");
    const phi = (1 + Math.sqrt(5)) / 2;
    const V = [];

    // (0, ±1, ±φ)
    for (const s1 of [1, -1]) {
      for (const sPhi of [1, -1]) {
        V.push([0, s1 * 1, sPhi * phi]);
      }
    }

    // (±1, ±φ, 0)
    for (const s1 of [1, -1]) {
      for (const sPhi of [1, -1]) {
        V.push([s1 * 1, sPhi * phi, 0]);
      }
    }

    // (±φ, 0, ±1)
    for (const sPhi of [1, -1]) {
      for (const s1 of [1, -1]) {
        V.push([sPhi * phi, 0, s1 * 1]);
      }
    }

    return V;
  }

  function dodecahedron() {
    // console.log("       dodecahedron!");
    const phi = (1 + Math.sqrt(5)) / 2;
    const inv = 1 / phi;
    const V = [];

    // (±1, ±1, ±1)
    for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
      V.push([sx, sy, sz]);
    }

    // (0, ±1/φ, ±φ) and its cyclic permutations only; the other three orderings
    // belong to a differently oriented dodecahedron
    for (const sInv of [1, -1]) for (const sPhi of [1, -1]) {
      V.push([0, sInv * inv, sPhi * phi]);
      V.push([sInv * inv, sPhi * phi, 0]);
      V.push([sPhi * phi, 0, sInv * inv]);
    }

    return V;
  }

  // 4D extra: 24-cell (all permutations of (±1, ±1, 0, 0))
  function cell24() {
    // console.log("      cell24()...");
    const V = [];
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        for (const si of [1, -1]) for (const sj of [1, -1]) {
          const v = [0, 0, 0, 0];
          v[i] = si; v[j] = sj;
          V.push(v);
        }
      }
    }
    return V;
  }

  // ---------- decision logic ----------

  // n = 2 (any m ≥ 3 is a regular m-gon)
  if (n === 2) {

    if (V >= 2) {
        //console.log("dimensions == 2   making a regular polygon. V:", V);
        return regular2DPolygon(V);
    }
    return false;
  }

  // n ≥ 3 core families
  // If multiple families share the same vertex count (rare beyond degenerate cases),
  // we return the first by a stable preference: simplex → hypercube → cross → extras.
  if (V === n + 1) return simplex(n); // n-simplex
  if (V === (1 << n)) return hypercube(n); // n-cube
  if (V === 2 * n) return cross(n); // n-orthoplex

  // n = 3 extras
  if (n === 3) {
    //console.log("n == 3   possible extra? ...  V:", V);
    if (V === 12) return icosahedron();
    if (V === 20) return dodecahedron();
  }

  // n = 4 extra
  if (n === 4 && V === 24) {
      //console.log("     4D, 24 vertices -- regular polytope");
      return cell24();
  }

  return false;

}

// ----- examples -----
// regularPolytopeVertices(3, 4)  // tetrahedron (simplex)
// regularPolytopeVertices(3, 6)  // octahedron (cross-polytope)
// regularPolytopeVertices(3, 8)  // cube (hypercube)
// regularPolytopeVertices(3, 12) // icosahedron
// regularPolytopeVertices(3, 20) // dodecahedron
// regularPolytopeVertices(4, 5)  // 5-cell (simplex)
// regularPolytopeVertices(4, 16) // tesseract (hypercube)
// regularPolytopeVertices(4, 8)  // 16-cell (cross-polytope)
// regularPolytopeVertices(4, 24) // 24-cell
// regularPolytopeVertices(2, 7)  // regular heptagon
// regularPolytopeVertices(5, 10) // cross-polytope in 5D
// regularPolytopeVertices(5, 11) // false (no convex regular with 11 vertices in 5D)
