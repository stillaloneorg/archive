// look-1: how a close look settles the places where two readings differ. Pure: the archive's verifier replays it from the three raw files.
// The text is the look's. A word is certain only when the look and a reading both have it there without doubt; any other word is marked [?word?].
export type Side = { a: string; b: string };
export type Answer = string | null;
export type Outcome = { answer: "a" | "b" } | { answer: "text"; text: string } | null;
type Atom = { raw: string; key: string; word: boolean; sure: boolean; gap: string; cell: number };

const fixed = /^\[(illegible|redacted(?:: [^\[\]]*)?|signature|x|mark: [^\[\]]*|image: [^\[\]]*)\]/;
// A word without the punctuation around it; a sign stays with it (-5, $5, 50%, .45, ☒Yes).
const parts = (word: string) => /\p{N}/u.test(word)
  ? word.match(/^((?:(?!\.\p{N})[^\p{L}\p{M}\p{N}\p{S}\p{Pd}%#])*)([\s\S]*?)([^\p{L}\p{M}\p{N}\p{S}\p{Pd}%#]*)$/u)!
  : word.match(/^([^\p{L}\p{M}\p{N}\p{S}]*)([\s\S]*?)([^\p{L}\p{M}\p{N}\p{S}]*)$/u)!;
const key = (word: string) => { const w = word.toLowerCase(); return parts(w)[2] || w; };

export function atoms(text: string): Atom[] {
  const out: Atom[] = [];
  let rest = text.normalize("NFC"), gap = "", cell = 0; // cell: the column of a table row, so that a value never counts in another column
  const add = (raw: string, key: string, word = false, sure = true) => {
    if (gap.startsWith("\n")) cell = 0;
    out.push({ raw, key, word, sure, gap, cell });
    if (raw === "|") cell++;
    gap = "";
  };
  while (rest) {
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^\s+/))) gap = /\n\s*\n/.test(m[0]) ? "\n\n" : m[0].includes("\n") ? "\n" : " ";
    else if ((m = rest.match(fixed))) add(m[0], m[0]);
    else if ((m = rest.match(/^\[(handwritten|stamp|folio):/))) add(m[0], "[");
    else if ((m = rest.match(/^\[\?([\s\S]*?)\?\]/))) for (const [i, w] of m[1].split(/\s+/).filter(Boolean).entries()) { if (i) gap = " "; add(w, key(w), /[\p{L}\p{N}]/u.test(w), false); }
    else if ((m = rest.match(/^[\]|]/))) add(m[0], m[0]);
    else { m = rest.match(/^\[?[^\s\[\]|]+/) ?? rest.match(/^[\s\S]/)!; const k = key(m[0]); add(m[0], k, /[\p{L}\p{N}]/u.test(k)); }
    rest = rest.slice(m![0].length);
  }
  return out;
}

const same = (x: Atom, y: Atom) => x.key === y.key && x.cell === y.cell;
// Positions of x that stand in y in the same order (longest common subsequence).
function shared(x: Atom[], y: Atom[]): number[] {
  const n = x.length, m = y.length, t = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = same(x[i], y[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const at = new Array(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) { if (same(x[i], y[j])) at[i++] = j++; else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
  return at;
}

const doubt = (word: string) => { const m = parts(word); return m[2] ? m[1] + "[?" + m[2] + "?]" + m[3] : word; };
// The brackets a text opens or closes for its neighbours: a place inside [stamp: …] or [?…?] carries only one of the two.
function loose(text: string): string {
  const left: string[] = [];
  for (const [t] of text.matchAll(/\[\??|\??\]/g)) if (t.endsWith("]") && left.at(-1)?.startsWith("[") && (t === "?]" || left.at(-1) === "[")) left.pop(); else left.push(t);
  return left.join("");
}
const flat = (text: string) => text.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
// What no look may lose or repeat: words, signs and marks, but not punctuation or [illegible]; `all` adds brackets and cells.
const held = (text: string, all = false) => count(atoms(text)
  .filter(x => x.raw !== "[illegible]" && (x.word || /[\p{S}[]/u.test(x.raw) && x.key !== "[" && x.raw !== "|" || all && /[[\]|]/.test(x.raw)))
  .map(x => x.raw.startsWith("[redacted") ? "[redacted]" : x.key));

// null: the look is malformed or far too long, or carries a label, a mark or a sign that no reading has at that place.
export function merged(side: Side, look: string): string | null {
  if (/(?![\t\n\r])[\p{Cc}\p{Cs}]|[⟦⟧]/u.test(look) || look.length > 4 * Math.max(side.a.length, side.b.length) + 1000) return null;
  const L = atoms(look), A = atoms(side.a), B = atoms(side.b);
  if (L.length * Math.max(A.length, B.length) > 4_000_000) return null; // the table of `shared` must fit in a Worker
  const inA = shared(L, A), inB = shared(L, B);
  let out = "";
  for (const [i, x] of L.entries()) {
    const a = A[inA[i]], b = B[inB[i]];
    if (x.raw.startsWith("[") && x.key !== "[" && !fixed.test(x.raw)) return null;
    if (x.word) out += x.gap + (x.sure && (a?.sure || b?.sure) ? x.raw : doubt(x.raw));
    else if (x.raw === "[illegible]" || x.raw === a?.raw || x.raw === b?.raw || /^[^\p{L}\p{N}\p{S}\p{Pd}\[\]|]+$/u.test(x.raw)) out += x.gap + x.raw;
    else return null;
  }
  return out.trim();
}

function count(list: string[]) { const c = new Map<string, number>(); for (const w of list) c.set(w, (c.get(w) ?? 0) + 1); return c; }

// page = the agreed text with ⟦n⟧ at each place. A place stays open (null) when the finished page would repeat or lose what the readings do not.
export function settle(page: string, sides: Side[], looks: Answer[], full: Side): Outcome[] {
  const a = held(full.a), b = held(full.b), at = (c: Map<string, number>, w: string) => c.get(w) ?? 0;
  const base = held(page.replace(/⟦\d+⟧/g, " "));
  const text = looks.map((look, i) => look === null ? null : merged(sides[i], look));
  const own = text.map(t => held(t ?? "")), left = sides.map(side => held(side.a)), right = sides.map(side => held(side.b));
  const out = text.map((t, i): Outcome => {
    if (t === null) return null;
    const { a, b } = sides[i], [inA, inB, inText] = [a, b, t].map(x => held(x, true));
    for (const [w, n] of inA) if (Math.min(n, at(inB, w)) > at(inText, w)) return null;
    for (const [w, n] of own[i]) if (at(inA, w) + at(inB, w) > 0 && n > Math.max(at(inA, w), at(inB, w))) return null;
    if (flat(t) === flat(a)) return { answer: "a" };
    if (flat(t) === flat(b)) return { answer: "b" };
    // A look that no reading shares and that holds no word, such as "[illegible]", does not outweigh a sure word.
    if (!atoms(t).some(x => x.word) && atoms(a + "\n" + b).some(x => x.word && x.sure)) return null;
    const edge = loose(t); // a place that cuts a doubt mark closes only as one of the readings
    return t === "" || edge.includes("?") || ![loose(a), loose(b)].includes(edge) ? null : { answer: "text", text: t };
  });
  // Opening a place changes the page's counts, so look again until none opens.
  for (let changed = true; changed;) {
    changed = false;
    const now = new Map(base), add = (w: string, n: number) => now.set(w, at(now, w) + n);
    // An open place counts only with what both its readings have.
    for (const [i, o] of out.entries()) for (const [w, n] of o ? own[i] : left[i]) add(w, o ? n : Math.min(n, at(right[i], w)));
    for (const [i, o] of out.entries()) if (o && ([...own[i]].some(([w, n]) => n && at(now, w) > Math.max(at(a, w), at(b, w)) && at(a, w) + at(b, w) > 0)
      || [...left[i].keys(), ...right[i].keys()].some(w => at(now, w) < Math.min(at(a, w), at(b, w))))) { out[i] = null; changed = true; }
  }
  return out;
}
