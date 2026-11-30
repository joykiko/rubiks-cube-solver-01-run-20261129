# Rubik's Cube Solver — two-phase search over six views

A single-file Node program (`main.ts`, no dependencies) that solves every cube of a set: it reads
`/input/<id>/cube.txt` (54 facelets, Kociemba order U R F D L B; `MAKEFUN_INPUT_DIR` overrides) and writes
`/output/<id>/solution.txt` with a half-turn-metric move string.

## How it works

- **Cubie model.** The cube is held as corner/edge permutations plus orientations, using the competition's
  own move definitions (transcribed from the kit's published `cube.mjs` and cross-checked against it).
- **Two-phase IDA\*.** Phase 1 drives (corner twist, edge flip, slice position) into the G1 subgroup;
  phase 2 finishes with the ten G1 moves. Both phases search over coordinates, pruned by exact
  distance tables for paired coordinates — twist×slice and flip×slice for phase 1,
  corner-permutation×slice-permutation and edge-permutation×slice-permutation for phase 2. All tables are
  built at start-up from the move definitions; nothing is loaded from disk or network.
- **Improvement search, not first-solution.** The house baseline stops at cubejs's first solution of at
  most 22 moves. This solver takes a first solution per view, then keeps re-searching with a one-smaller
  length limit, round-robin over **six views** of the cube — three phase-1 axes (whole-cube rotations of
  the facelet string, letters renamed so the centres read home; solutions mapped back through the inverse
  face permutation) × the cube and its inverse — until a fixed node budget is spent.
- **Phase-2 cache.** Every reached G1 state caches its best completion and a proven lower bound, so
  repeated prefixes and repeated length limits never re-search the same endgame.
- **Final tidy.** Adjacent turns of one face are merged, exploiting that opposite faces commute
  (A B A → B A2); the result is kept only if it still solves the cube.
- **Determinism.** Budgets are node counts. The program never reads the clock or anything random, so two
  executions write byte-identical outputs (verified).

## Measured results

Practice set (the kit's own scorer, `program/scorer/score.ts`, on `practice/input`):

| | score (of 1,000,000) | passed | solution lengths |
|---|---|---|---|
| **This entry** | **698,800** | 1 (10/10 answered) | 16, 20, 18, 20, 18, 20, 20, 19, 20, 17 |
| House baseline (two-phase 1.0.0) | 564,967 | 1 | 21–22 on every cube |

Random scrambles drawn exactly like the competition generator (16–18 moves, no cancelling neighbours),
100 cubes, every solution replayed and verified with the kit's own `Cube`:

- length: min 13, median 19, **mean 18.90**, max 21 — all 100 solved
- time: mean 0.45 s per cube locally; the full practice set (table build + 10 cubes) runs in **6.2 s**,
  far inside the 60-second wall for the whole set

## How this maps to the competition's criteria

- **Harness program/v1**: `main.ts` at the repository root, Node 22, JavaScript/TypeScript source only,
  nothing installed; one run answers all 10 instances, each `solution.txt` well under the 1,024-byte cap.
- **Determinism**: node budgets only, no wall clock, no randomness — two executions are byte-identical.
- **Gate**: every instance answered in format (practice: `passed = 1`, `answered = 10`).
- **Score**: 1,000 × mean checker points — 698,800 on the practice set via shorter solutions
  (points grow as (par / moves)², so the improvement search is aimed exactly at the metric).
- **Size**: the whole repository is ~25 KB, far under the 1 MiB cap; everything the entry runs is in it.
- **Beat the baseline**: 698,800 > 564,967 on the practice set (the scored set is drawn after the
  deadline; the same generator distribution was used for the 100-scramble test above).

## Running it

Run `node main.ts` with Node 22. It reads every instance directory under `MAKEFUN_INPUT_DIR`
(default `/input`), expecting a `cube.txt` of 54 facelets in U R F D L B order in each, and writes the
matching `solution.txt` under `MAKEFUN_OUTPUT_DIR` (default `/output`). A solved cube gets an empty
solution line; every other cube gets one half-turn-metric move string, and a second run over the same
input produces byte-identical files.

## Honest weakness

Two-phase decompositions bottom out around 19 moves on these shallow scrambles, while the cubes' optimal
solutions are nearer 16–17. An optimal IDA\* finisher with large pattern databases could close part of
that gap, at real risk to the 60-second wall and to determinism; the current design takes the safe side
of that trade — a large, verified margin over the baseline at about a tenth of the time budget.
