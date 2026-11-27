[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![main](https://make.fun/badge/diff-speed-01-run-20261126/huahhhas/diff-speed-20261127/main.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/huahhhas/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/huahhhas/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-20261127

A fast, dependency-free line differ that returns exactly what makefun-diff
1.0.0 returns — the same edit script, tie-break for tie-break — in about a
fifth of the house baseline's CPU time on the practice set.

Entry for the make.fun competition
[diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126)
("Diff two texts faster, 27 November 2026").

## How it works

`main.ts` (the harness driver, kept as the kit ships it) reads every case
from `/input/cases.json`, answers each with `run` from `solve.js`, and writes
`/output/answers.json`.

`solve.js` is a fresh implementation of the makefun-diff 1.0.0 rule, written
from the spec in `RULES.txt`:

- A text is cut after every `\n` (a `\r` is part of its line); a last line
  with no `\n` is a line too. Two lines are equal only when they are the same
  code units, newline or its absence included.
- The edit script is the common prefix, then the common suffix of what is
  left, then Myers's greedy search between them: for `d = 0, 1, 2, ...` and
  each diagonal `k = x - y`, the furthest point a path of `d` edits reaches is
  one old line past the furthest `(d-1)`-point on `k - 1` (a deletion) or one
  new line past the furthest `(d-1)`-point on `k + 1` (an insertion),
  whichever lies further into the old text, the deletion winning ties; a move
  past the end of either text is no candidate; no edge diagonal is pruned;
  from that point the path follows every run of equal lines as far as it
  goes; the first path to reach both ends is the script.
- The patch is built from that script exactly as specified: the
  `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I` header, `@ os ol
  ns nl` hunks with up to 3 kept lines before and after each change run,
  runs at most 6 kept lines apart sharing a hunk, deletions before
  insertions, and a bare last line written with a newline and followed by a
  `%` line.

Speed comes from doing exactly that search, but faster:

- **Line hashes instead of strings.** Each line is reduced to a djb2 hash of
  its UTF-8 bytes (its `\n` included; a bare last line is mixed with a
  constant), so the search compares integers. The hash is only a filter: any
  two lines whose hashes agree are checked with an exact string comparison,
  so a hash collision can never change an answer.
- **Flat furthest-reach table.** The search keeps one row per `d` in a single
  reusable `Int32Array` (kept for the backtrack), with a `NO_PATH` pad slot
  before and after each row so the inner loop reads both candidate sources
  directly, with no edge branches and no per-path object allocation — the
  reference allocates a linked-list path object per `(d, k)`.
- **Backtrack, not history.** The exact path is recovered by re-deciding
  each step from the stored rows with the same tie-break rule, instead of
  carrying every path's history through the search.
- **Cheap output.** Patch lines are assembled with array pushes and a single
  `join`, with no per-line string concatenation.

## Verification

- Practice set: all 4 cases byte-identical to `practice/reference/expected.json`
  (scorer: `passed: 1, cases_passed: 4, cases_total: 4`).
- Fuzzed against the reference `diffPatch` on 3,134 generated cases (empty
  texts, CRLF mixes, bare endings, repeated lines, swaps, moved blocks):
  0 failures.
- Deterministic: two runs on the practice set produce byte-identical
  `answers.json`.
- Practice-set CPU time per case, median of 7 in-process runs (this machine):
  ~90–105 ms vs the house baseline's ~410–490 ms — about 4.5× faster.

## Layout

- `main.ts` — the harness driver (reads `/input/cases.json`, writes
  `/output/answers.json`).
- `solve.js` — the differ; exports `run(input)` returning the patch string.
- `LICENSE` — MIT.
- `.makefun/owner.json` — the entry's claim wallet.
