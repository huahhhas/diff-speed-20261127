// Fast line diff, a fresh implementation of the makefun-diff 1.0.0 rule.
//
// The rule (RULES.txt): a text is cut after every "\n" (a "\r" is part of its
// line); a last line with no "\n" is a line too. Two lines are equal only when
// they are the same code units, newline or its absence included. The edit
// script is the common prefix, then the common suffix of what is left, then
// between them Myers's greedy search from the first lines: for d = 0, 1, 2, ...
// and each diagonal k = x - y from -d to d in steps of 2, the furthest point a
// path of d edits reaches on k is one old line past the furthest (d-1)-point
// on diagonal k - 1 (a deletion) or one new line past the furthest (d-1)-point
// on diagonal k + 1 (an insertion), whichever lies further into the old text,
// and the deletion when both reach the same point; a move past the end of
// either text is no candidate; no edge diagonal is pruned; from that point the
// path follows every run of lines equal in both as far as it goes; the first
// path to reach both ends is the script. The patch is then built from that
// script exactly as the rule states (header line, "@ os ol ns nl" hunks with
// up to 3 kept lines before and after each change run, runs at most 6 kept
// lines apart sharing a hunk, deletions before insertions, a bare last line
// written with a newline and followed by a "%" line).
//
// Speed comes from doing exactly that search, but on integer line hashes
// instead of strings, with the furthest-reach table kept in one flat
// Int32Array (one row per d, kept for the backtrack) and no object allocated
// per path. The search itself is the same search, step for step, so the
// script — including every tie-break — is the same script.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';
/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// ---------------------------------------------------------------- tokenizing

// A line's identity is a djb2 hash of its bytes (its "\n" included for a
// terminated line; a bare last line's hash is mixed with a constant, so it
// differs from the same content terminated). The hash is only a filter: any
// two lines whose hashes agree are checked with linesEqual, so equality is
// always the exact string equality the rule needs, and a hash collision can
// never change an answer. Hashing over the text's UTF-8 bytes (one native
// encode, then cheap byte indexing) is far faster than hashing the split
// strings, whose sliced-string hashing dominates a Map-based interning.
const encoder = new TextEncoder();

/** Whether line i of tokA is the same line as line j of tokB, exactly. */
function linesEqual(tokA, i, tokB, j) {
  const aBare = tokA.bare && i === tokA.last;
  const bBare = tokB.bare && j === tokB.last;
  if (aBare !== bBare) return false;
  return tokA.parts[i] === tokB.parts[j];
}

// A text's lines: parts is text.split('\n'); lines 0..last-1 end in "\n" and
// the last line, when the text does not end in "\n" and is not empty, is bare.
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  const n = last + (bare ? 1 : 0);
  const hashes = new Int32Array(n);
  const bytes = encoder.encode(text);
  let h = 5381;
  let li = 0;
  let lastNl = -1;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    h = ((h * 33) + c) | 0;
    if (c === 10) {
      hashes[li++] = h;
      h = 5381;
      lastNl = i;
    }
  }
  if (bare) {
    let h2 = 5381;
    for (let i = lastNl + 1; i < bytes.length; i++) h2 = ((h2 * 33) + bytes[i]) | 0;
    hashes[last] = h2 ^ 0x9e3779b9;
  }
  return { parts, last, bare, hashes, n };
}

// ---------------------------------------------------------------- Myers search

// The furthest-reach table, one flat Int32Array reused across calls: row d
// holds d + 1 entries, entry j = (k + d) / 2 for diagonal k, the number of old
// lines consumed on that diagonal (0x7fffffff when no path of d edits reaches
// it — a value no real reach takes, since a reach is at most the old length).
const NO_PATH = 0x7fffffff;
let vbuf = new Int32Array(1 << 20);
let voff = [];
let vused = 0;

function ensureRows(d) {
  // Reserve row d (d + 2 entries: d + 1 diagonals plus a NO_PATH pad after
  // them, so the next row's loop can read one entry past the row's end).
  if (vused + d + 2 > vbuf.length) {
    const grown = new Int32Array(vbuf.length * 2);
    grown.set(vbuf.subarray(0, vused));
    vbuf = grown;
  }
  voff[d] = vused;
  vused += d + 2;
}

/**
 * The edit runs of a into b (two Int32Array views of the middle slices' line
 * hashes), [{ kind, count }] in order, exactly the reference's greedy search:
 * same diagonals, same candidates, same deletion-wins tie-break, same
 * end-of-text rules. tokA/tokB with offsets a0/b0 are the texts, for the
 * exact string check behind a hash agreement.
 */
function editRuns(a, b, tokA, a0, tokB, b0) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];

  vused = 1;
  voff.length = 0;
  let V = vbuf;
  // Slot 0 is a permanent NO_PATH pad, so a row's first diagonal can read
  // the entry before its row (its missing deletion source) like any other.
  V[0] = NO_PATH;

  // d = 0: the snake from (0, 0).
  ensureRows(0);
  V = vbuf;
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y] && linesEqual(tokA, a0 + x, tokB, b0 + y)) {
    x++;
    y++;
  }
  V[voff[0]] = x;
  V[voff[0] + 1] = NO_PATH;
  let foundD = -1;
  let foundK = 0;
  if (x === n && y === m) {
    foundD = 0;
  } else {
    outer: for (let d = 1; d <= n + m; d++) {
      ensureRows(d);
      V = vbuf;
      const prevOff = voff[d - 1];
      const curOff = voff[d];
      // Diagonal k, from -d to d in steps of 2. Its deletion source is row
      // d - 1, entry j - 1 and its insertion source entry j; both are read
      // directly (the pads before and after row d - 1 stand for the missing
      // source of the edge diagonals), so no iteration depends on another.
      let pPrev = prevOff;
      let pCur = curOff;
      for (let k = -d; k <= d; k += 2) {
        const xDel = V[pPrev - 1];
        const xIns = V[pPrev++];
        // A deletion needs an old line left to delete (xDel < n); an
        // insertion a new line left to insert (its y after the move, xIns - k,
        // at most m). The deletion's reach is xDel + 1, the insertion's xIns;
        // the deletion wins when both reach the same point.
        const xd = xDel < n ? xDel + 1 : -1;
        const xi = xIns - k <= m ? xIns : -1;
        let xx = xd >= xi ? xd : xi;
        if (xx < 0) {
          V[pCur++] = NO_PATH;
          continue;
        }
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy] && linesEqual(tokA, a0 + xx, tokB, b0 + yy)) {
          xx++;
          yy++;
        }
        V[pCur++] = xx;
        if (xx === n && yy === m) {
          foundD = d;
          foundK = k;
          break outer;
        }
      }
      V[pCur] = NO_PATH;
    }
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack the one path the search took, re-deciding each step with the
  // same rule on the stored rows, and collect its runs in reverse.
  const rev = [];
  let k = foundK;
  x = n;
  for (let d = foundD; d >= 1; d--) {
    const prevOff = voff[d - 1];
    const j = (k + d) / 2;
    const xDelPrev = k > -d ? V[prevOff + j - 1] : NO_PATH;
    const xInsPrev = k < d ? V[prevOff + j] : NO_PATH;
    const del = xDelPrev < n && (xInsPrev - k > m || xDelPrev + 1 >= xInsPrev);
    const snakeStart = del ? xDelPrev + 1 : xInsPrev;
    const snake = x - snakeStart;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    if (del) {
      rev.push({ kind: DELETE, count: 1 });
      x = xDelPrev;
      k = k - 1;
    } else {
      rev.push({ kind: INSERT, count: 1 });
      x = xInsPrev;
      k = k + 1;
    }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  // Consecutive steps of one kind are one run (the reference's path merges
  // them into one component).
  const runs = [];
  for (const r of rev) {
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun.kind === r.kind) lastRun.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

/** A patch line: its op, the line's body, a newline, and "%" on a line of its own when the line had none. */
function pushWritten(out, op, tok, i) {
  out.push(op);
  if (i < tok.last) {
    out.push(tok.parts[i], '\n');
  } else {
    out.push(tok.parts[tok.last], '\n%\n');
  }
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.n;
  const m = b.n;
  const aH = a.hashes;
  const bH = b.hashes;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aH[prefix] === bH[prefix] && linesEqual(a, prefix, b, prefix)) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aH[n - 1 - suffix] === bH[m - 1 - suffix] && linesEqual(a, n - 1 - suffix, b, m - 1 - suffix)) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(aH.subarray(prefix, n - suffix), bH.subarray(prefix, m - suffix), a, prefix, b, prefix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushWritten(out, '=', a, at);
      for (let i = 0; i < c.dels; i++) pushWritten(out, '-', a, c.o + i);
      for (let i = 0; i < c.ins; i++) pushWritten(out, '+', b, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushWritten(out, '=', a, at);
  }
  return out.join('');
}
