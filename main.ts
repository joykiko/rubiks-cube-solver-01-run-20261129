// rubiks-cube-solver-01 entry: a two-phase (Kociemba) solver with a node-budgeted improvement search over
// six views of the cube (three phase-1 axes x the cube and its inverse).
//
// How it works
//   * The cube is held in cubie form (corner/edge permutation + orientation), matching the facelet order and
//     the 18 half-turn-metric moves of the competition's cube definition (faces U, R, F, D, L, B).
//   * Phase 1 drives (corner twist, edge flip, slice position) into the G1 subgroup; phase 2 finishes with
//     the ten G1 moves. Both phases are IDA* searches over coordinates, pruned by exact distance tables for
//     paired coordinates (twist x slice, flip x slice, corner-permutation x slice-permutation,
//     edge-permutation x slice-permutation). All tables are built at start-up from the move definitions.
//   * A first solution (at most 22 moves) is only the start: the search keeps the best solution found and
//     re-searches with a one-smaller length limit, round-robin over the six views, until a fixed node budget
//     is spent. Phase-2 results are cached per reached G1 state, so repeated prefixes and repeated limits
//     do not re-search the same endgame. A final pass merges adjacent turns that commute.
//   * The three axes come from rotating the cube on its facelet string: each facelet's 3D position and
//     normal (from the published net) are rotated, the letters are renamed so the centres read home again,
//     and a solution's moves are mapped back through the inverse face permutation (proper rotations keep
//     each turn's power).
//   * Determinism: the program never reads the clock or anything random. Budgets are node counts, so two
//     executions write byte-identical outputs.
//
// Input:  /input/<id>/cube.txt   (MAKEFUN_INPUT_DIR overrides, as in the kit's starter)
// Output: /output/<id>/solution.txt
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie cube (conventions identical to the competition's cube definition)
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
// The six clockwise quarter turns as cubie permutations/orientation deltas, transcribed from the
// competition's published move definitions (corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB
// DR DF DL DB FR FL BL BR). The author's test harness cross-checks them against the kit's own cube.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function compose(a, b) {
  // The cubie transform "a then b": result[to] reads through b, then a (the kit's multiply convention).
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; cp[to] = a.cp[from]; co[to] = (a.co[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; ep[to] = a.ep[from]; eo[to] = (a.eo[from] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// MOVES[m], m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = compose(cur, BASIC[f]); MOVES.push(cur); }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const oppFace = (f) => (f < 3 ? f + 3 : f - 3);

function applyMoves(cube, moves) {
  let c = cube;
  for (const m of moves) c = compose(c, MOVES[m]);
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCube(c) {
  const inv = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) inv.cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) inv.co[i] = (3 - c.co[inv.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) inv.ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) inv.eo[i] = c.eo[inv.ep[i]];
  return inv;
}
const invertMove = (m) => ((m / 3) | 0) * 3 + [2, 1, 0][m % 3];
const invertSeq = (moves) => moves.slice().reverse().map(invertMove);

// Facelet string -> cubie cube (the competition's Kociemba facelet order).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  const c = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations on the facelet string (for the three phase-1 axes)
// ---------------------------------------------------------------------------
// Each facelet's cubie position (x, y, z in -1..1) and outward normal, read off the published net:
// U row r runs B->F, D row r runs F->B, R and L and B columns run F->B / R->L as the net folds.
const FACELET_POS = [], FACELET_NRM = [];
{
  const put = (idx, p, n) => { FACELET_POS[idx] = p; FACELET_NRM[idx] = n; };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    put(0 + r * 3 + c, [c - 1, 1, r - 1], [0, 1, 0]);        // U
    put(9 + r * 3 + c, [1, 1 - r, 1 - c], [1, 0, 0]);        // R
    put(18 + r * 3 + c, [c - 1, 1 - r, 1], [0, 0, 1]);       // F
    put(27 + r * 3 + c, [c - 1, -1, 1 - r], [0, -1, 0]);     // D
    put(36 + r * 3 + c, [-1, 1 - r, c - 1], [-1, 0, 0]);     // L
    put(45 + r * 3 + c, [1 - c, 1 - r, -1], [0, 0, -1]);     // B
  }
}
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
// A rotation is a signed permutation of the axes: rot([x,y,z]) -> new coordinates.
function makeRotation(rot) {
  const key = (p, n) => p.join(',') + '|' + n.join(',');
  const at = new Map();
  for (let i = 0; i < 54; i++) at.set(key(FACELET_POS[i], FACELET_NRM[i]), i);
  const dest = new Array(54); // dest[i] = index the sticker at i moves to
  for (let i = 0; i < 54; i++) dest[i] = at.get(key(rot(FACELET_POS[i]), rot(FACELET_NRM[i])));
  const faceImage = FACE_NORMALS.map((n) => FACE_NORMALS.findIndex((m) => m.join() === rot(n).join()));
  const facePreimage = new Array(6);
  faceImage.forEach((img, f) => { facePreimage[img] = f; });
  return {
    // The rotated cube's facelet string, letters renamed so the centres read home again.
    apply(s) {
      const out = new Array(54);
      for (let i = 0; i < 54; i++) out[dest[i]] = FACES[faceImage[FACES.indexOf(s[i])]];
      return out.join('');
    },
    // A move made in the rotated frame, named in the original frame (power preserved).
    moveBack(m) { return facePreimage[(m / 3) | 0] * 3 + (m % 3); },
  };
}
const ROTATIONS = [
  makeRotation(([x, y, z]) => [x, y, z]),   // phase-1 axis U-D
  makeRotation(([x, y, z]) => [y, -x, z]),  // phase-1 axis R-L (U centre moves to R)
  makeRotation(([x, y, z]) => [x, z, -y]),  // phase-1 axis F-B (U centre moves to B)
];

// ---------------------------------------------------------------------------
// Coordinates and their move tables
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push(new Array(13).fill(0)); for (let k = 0; k <= n; k++) BINOM[n][k] = (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceOf(ep) {
  let s = 0, seen = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { seen++; s += BINOM[i][seen]; }
  return s;
}
const SLICE_HOME = sliceOf(IDENTITY.ep); // the slice coordinate when the four slice edges sit in the slice
function permRank(arr, n) {
  let r = 0;
  for (let i = 0; i < n - 1; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++; r = r * (n - i) + c; }
  return r;
}
function permUnrank(rank, n) {
  const vals = Array.from({ length: n }, (_, i) => i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const d = (rank / f) | 0; rank -= d * f; out[i] = vals.splice(d, 1)[0]; }
  return out;
}
function sliceUnrank(rank) {
  // Inverse of sliceOf: positions p0<p1<p2<p3 (colex ranking).
  const pos = new Array(4);
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= r) p++;
    pos[k - 1] = p; r -= BINOM[p][k];
  }
  return pos;
}

function buildMoveTables() {
  const T = {};
  T.twist = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8).fill(0); let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    const cube = { cp: IDENTITY.cp, co, ep: IDENTITY.ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) T.twist[t * 18 + m] = twistOf(compose(cube, MOVES[m]).co);
  }
  T.flip = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12).fill(0); let x = f, sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; x = (x / 2) | 0; sum += eo[i]; }
    eo[11] = sum % 2;
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep: IDENTITY.ep, eo };
    for (let m = 0; m < 18; m++) T.flip[f * 18 + m] = flipOf(compose(cube, MOVES[m]).eo);
  }
  T.slice = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = sliceUnrank(s);
    const ep = new Array(12); let si = 8, ni = 0;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? si++ : ni++;
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = sliceOf(compose(cube, MOVES[m]).ep);
  }
  T.corner = new Uint16Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cube = { cp: permUnrank(c, 8), co: IDENTITY.co, ep: IDENTITY.ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) T.corner[c * 18 + m] = permRank(compose(cube, MOVES[m]).cp, 8);
  }
  // UD-edge permutation (40320) and slice-edge permutation (24): meaningful on G1 cubes; entries for moves
  // that leave G1 are never read (phase 2 uses only the ten G1 moves) and are filled with 0.
  T.edge = new Uint16Array(40320 * 18);
  for (let e = 0; e < 40320; e++) {
    const ep = permUnrank(e, 8).concat([8, 9, 10, 11]);
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) {
      const r = compose(cube, MOVES[m]);
      let ok = true;
      for (let i = 0; i < 8; i++) if (r.ep[i] >= 8) { ok = false; break; }
      T.edge[e * 18 + m] = ok ? permRank(r.ep.slice(0, 8), 8) : 0;
    }
  }
  T.slicePerm = new Uint16Array(24 * 18);
  for (let sp = 0; sp < 24; sp++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(sp, 4).map((v) => v + 8));
    const cube = { cp: IDENTITY.cp, co: IDENTITY.co, ep, eo: IDENTITY.eo };
    for (let m = 0; m < 18; m++) {
      const r = compose(cube, MOVES[m]);
      let ok = true;
      for (let i = 8; i < 12; i++) if (r.ep[i] < 8) { ok = false; break; }
      T.slicePerm[sp * 18 + m] = ok ? permRank(r.ep.slice(8).map((v) => v - 8), 4) : 0;
    }
  }
  return T;
}

// Exact-distance pruning tables over coordinate pairs, by breadth-first search from the solved pair.
function buildPrune(moveA, sizeA, moveB, sizeB, moves, start) {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  dist[start] = 0;
  let frontier = [start];
  let d = 0;
  while (frontier.length > 0) {
    d++;
    const next = [];
    for (const idx of frontier) {
      const a = (idx / sizeB) | 0, b = idx - a * sizeB;
      const aRow = a * 18, bRow = b * 18;
      for (const m of moves) {
        const ni = moveA[aRow + m] * sizeB + moveB[bRow + m];
        if (dist[ni] === 255) { dist[ni] = d; next.push(ni); }
      }
    }
    frontier = next;
  }
  return dist;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U,U2,U', R2, F2, D,D2,D', L2, B2

const MT = buildMoveTables();
const pruneTS = buildPrune(MT.twist, 2187, MT.slice, 495, ALL_MOVES, SLICE_HOME);
const pruneFS = buildPrune(MT.flip, 2048, MT.slice, 495, ALL_MOVES, SLICE_HOME);
const pruneCS = buildPrune(MT.corner, 40320, MT.slicePerm, 24, P2_MOVES, 0);
const pruneES = buildPrune(MT.edge, 40320, MT.slicePerm, 24, P2_MOVES, 0);

// ---------------------------------------------------------------------------
// Two-phase search. One attempt = searchVariant() under a node cap; solveCube()
// spends a per-cube budget across attempts and the six views.
// ---------------------------------------------------------------------------
let nodesUsed = 0;   // nodes spent on the cube currently being solved
let nodeCap = 0;     // absolute cap for the current attempt
let aborted = false; // the current attempt hit its cap
let foundMoves = null;

function dfs2(corn, edge, sli, depth, target, lastFace, path) {
  if (aborted) return false;
  if (depth === target) return corn === 0 && edge === 0 && sli === 0;
  const est = Math.max(pruneCS[corn * 24 + sli], pruneES[edge * 24 + sli]);
  if (depth + est > target) return false;
  for (const m of P2_MOVES) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === oppFace(lastFace) && face < lastFace) continue;
    if (++nodesUsed > nodeCap) { aborted = true; return false; }
    path.push(m);
    if (dfs2(MT.corner[corn * 18 + m], MT.edge[edge * 18 + m], MT.slicePerm[sli * 18 + m], depth + 1, target, face, path)) return true;
    path.pop();
  }
  return false;
}

// One phase-1 leaf: the prefix reaches G1; finish within `limit` total moves, using the view's cache of
// phase-2 results (per G1 state: a proven lower bound, and the best completion found so far).
function leaf(view, prefix, limit) {
  const after = applyMoves(view.cube, prefix);
  const corn = permRank(after.cp, 8);
  const edge = permRank(after.ep.slice(0, 8), 8);
  const sli = permRank(after.ep.slice(8).map((v) => v - 8), 4);
  const room = limit - prefix.length;
  const key = (corn * 40320 + edge) * 24 + sli;
  const hit = view.cache.get(key);
  if (hit !== undefined) {
    if (hit.sol !== null && hit.sol.length <= room) { foundMoves = prefix.concat(hit.sol); return true; }
    if (hit.lb > room) return false;
  }
  const lb2 = Math.max(pruneCS[corn * 24 + sli], pruneES[edge * 24 + sli]);
  if (lb2 > room) { view.cache.set(key, { lb: lb2, sol: hit ? hit.sol : null }); return false; }
  const path2 = [];
  for (let d2 = lb2; d2 <= room; d2++) {
    path2.length = 0;
    if (dfs2(corn, edge, sli, 0, d2, -1, path2)) {
      const sol = path2.slice();
      view.cache.set(key, { lb: lb2, sol });
      foundMoves = prefix.concat(sol);
      return true;
    }
    if (aborted) return false;
  }
  view.cache.set(key, { lb: room + 1, sol: hit ? hit.sol : null }); // exhausted: this state needs > `room` moves
  return false;
}

function dfs1(view, tw, fl, sl, depth, target, limit, lastFace, path) {
  if (aborted) return false;
  if (depth === target) {
    if (tw === 0 && fl === 0 && sl === SLICE_HOME) return leaf(view, path.slice(), limit);
    return false;
  }
  const est = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  if (depth + est > target) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === oppFace(lastFace) && face < lastFace) continue;
    if (++nodesUsed > nodeCap) { aborted = true; return false; }
    path.push(m);
    if (dfs1(view, MT.twist[tw * 18 + m], MT.flip[fl * 18 + m], MT.slice[sl * 18 + m], depth + 1, target, limit, face, path)) return true;
    path.pop();
  }
  return false;
}

// Search one view for a solution of at most `limit` moves. Returns the moves (in the view's frame) or null.
function searchVariant(view, limit) {
  const tw = twistOf(view.cube.co), fl = flipOf(view.cube.eo), sl = sliceOf(view.cube.ep);
  const lb1 = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
  foundMoves = null;
  for (let d1 = lb1; d1 <= limit; d1++) {
    if (dfs1(view, tw, fl, sl, 0, d1, limit, -1, [])) return foundMoves;
    if (aborted) return null;
  }
  return null;
}

// Merge adjacent turns of one face, using that opposite faces commute (A B A -> B A2, etc.).
function optimize(moves) {
  const pow = (m) => [1, 2, 3][m % 3];
  const mk = (face, p) => face * 3 + [0, 1, 2, 0][p]; // p in 1..3 quarter turns
  const M = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < M.length && !changed; i++) {
      const fa = (M[i] / 3) | 0, fb = (M[i + 1] / 3) | 0;
      if (fa === fb) {
        const p = (pow(M[i]) + pow(M[i + 1])) % 4;
        if (p === 0) M.splice(i, 2); else M.splice(i, 2, mk(fa, p));
        changed = true;
      }
    }
    for (let i = 0; i + 2 < M.length && !changed; i++) {
      const fa = (M[i] / 3) | 0, fb = (M[i + 1] / 3) | 0, fc = (M[i + 2] / 3) | 0;
      if (fa === fc && fb === oppFace(fa)) {
        const p = (pow(M[i]) + pow(M[i + 2])) % 4;
        const mid = M[i + 1];
        if (p === 0) M.splice(i, 3, mid); else M.splice(i, 3, mid, mk(fa, p));
        changed = true;
      }
    }
  }
  return M;
}

const PER_CUBE_BUDGET = 15000000; // total search nodes per cube, all views and attempts together
const FIRST_CAP = 400000;         // node cap for a view's first-solution attempt
const IMPROVE_CAP = 1200000;      // node cap per improvement attempt

function solveCube(facelets, budget = PER_CUBE_BUDGET, startLimit = 22) {
  nodesUsed = 0;
  // The six views: three axes, each as the cube and as its inverse; map() names a view-frame solution
  // back in the original cube's moves.
  const views = [];
  for (const rot of ROTATIONS) {
    const rotated = rot.apply(facelets);
    const cube = fromFacelets(rotated);
    views.push({ cube, cache: new Map(), map: (s) => s.map((m) => rot.moveBack(m)) });
    views.push({ cube: invertCube(cube), cache: new Map(), map: (s) => invertSeq(s).map((m) => rot.moveBack(m)) });
  }
  let best = null;
  const attempt = (view, limit, cap) => {
    nodeCap = Math.min(nodesUsed + cap, budget);
    aborted = false;
    const sol = searchVariant(view, limit);
    if (sol === null) return false;
    const mapped = view.map(sol);
    if (best === null || mapped.length < best.length) best = mapped;
    return true;
  };
  // First solutions, one per view.
  for (const v of views) {
    if (nodesUsed >= budget) break;
    attempt(v, startLimit, FIRST_CAP);
  }
  // Improvement rounds at a shrinking limit, round-robin over the views.
  while (best !== null && best.length > 13 && nodesUsed < budget) {
    const limit = best.length - 1;
    let improved = false;
    for (const v of views) {
      if (nodesUsed >= budget) break;
      if (attempt(v, limit, IMPROVE_CAP)) improved = true;
      if (best.length <= limit) break; // reached this round's limit; drop to the next one
    }
    if (!improved) break;
  }
  if (best === null) return []; // should not happen; answer in format regardless
  const cube0 = views[0].cube;
  const opt = optimize(best);
  if (opt.length < best.length && isSolved(applyMoves(cube0, opt))) best = opt;
  return best;
}

// ---------------------------------------------------------------------------
// Main: answer every instance of the set
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
