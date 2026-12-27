// look-2: how a close look settles the places where two readings differ. Pure: the archive's verifier replays it from the three raw files.
// The text is the look's. A word is certain only when the look and a reading both have it without doubt; any other word is marked [?word?].
//
// look-2 = look-1, unchanged, and then a second pass over the places look-1 leaves open. Nothing look-1 settles is touched,
// so every departure below (D1–D6) applies only to places that would otherwise wait for a person.
//   D1  "---", "- - -", "—" and "[mark: no answer]" are one thing, the mark of an empty form field. It is not a word and the page does not count it,
//       but a mark both readings have at a place stays there.
//   D2  a [redacted] of the look that no reading shares is published as [illegible]: something is there, what it is stays unsaid.
//   D3  a [handwritten: …], [stamp: …] or [folio: …] label that no reading shares passes; the words inside it still need a reading.
//   D4  the open places of one page are settled together: a word may stand at a place more often than its own two sides have it there,
//       while the count of the whole page allows it. So a line the readings put at different places settles at the one the look gives it.
//       What both readings have at a place still never leaves it.
//   D5  a text without words stands against a word one reading is sure of only when the page still holds the word as often as the
//       reading that has it most, also when the text equals one reading. When both readings are sure of a word there, it never does.
//   D6  when the page count fails, only the places that themselves differ from their readings in that word open, and the places
//       of the second pass open before any place look-1 settled.
export type Side = { a: string; b: string };
export type Answer = string | null;
export type Outcome = { answer: "a" | "b" } | { answer: "text"; text: string } | null;
type Atom = { raw: string; key: string; word: boolean; sure: boolean; gap: string; cell: number };

const NA = "[mark: no answer]";
const fixed = /^\[(illegible|redacted(?:: [^\[\]]*)?|signature|x|mark: [^\[\]]*|image: [^\[\]]*)\]/;
// A word without the punctuation around it; a sign stays with it (-5, $5, 50%, .45, ☒Yes).
const parts = (word: string) => /\p{N}/u.test(word)
  ? word.match(/^((?:(?!\.\p{N})[^\p{L}\p{M}\p{N}\p{S}\p{Pd}%#])*)([\s\S]*?)([^\p{L}\p{M}\p{N}\p{S}\p{Pd}%#]*)$/u)!
  : word.match(/^([^\p{L}\p{M}\p{N}\p{S}]*)([\s\S]*?)([^\p{L}\p{M}\p{N}\p{S}]*)$/u)!;
const key = (word: string) => { const w = word.toLowerCase(); return parts(w)[2] || w; };

// two = the second pass. D1: there a run of two or more dashes standing alone is the same atom as [mark: no answer].
export function atoms(text: string, two = false): Atom[] {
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
    else if (two && (m = rest.match(/^[-–—](?: ?[-–—])+(?=\s|$|\])/))) add(m[0], NA); // D1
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
// D1: in the second pass the empty-field mark is not counted either (in look-1 "---" never was, "[mark: no answer]" was).
const held = (text: string, all = false, two = false) => count(atoms(text, two)
  .filter(x => x.raw !== "[illegible]" && !(two && x.key === NA) && (x.word || (two ? /[\p{S}[%#]/u : /[\p{S}[]/u).test(x.raw) && x.key !== "[" && x.raw !== "|" || all && /[[\]|]/.test(x.raw)))
  .map(x => x.raw.startsWith("[redacted") ? "[redacted]" : x.key));
const bad = (look: string) => /(?![\t\n\r])[\p{Cc}\p{Cs}]|[⟦⟧]/u.test(look);

// look-1, unchanged. null: the look is malformed or far too long, or carries a label, a mark or a sign that no reading has at that place.
export function merged(side: Side, look: string): string | null {
  if (bad(look) || look.length > 4 * Math.max(side.a.length, side.b.length) + 1000) return null;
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

// The second pass's text of a place, as `merged` with D1 to D3. room: how long a look may be here, since a moved line can stand at any open place.
function wider(side: Side, look: string, room: number): string | null {
  if (bad(look) || look.length > room) return null;
  const L = atoms(look, true), A = atoms(side.a, true), B = atoms(side.b, true);
  if (L.length * Math.max(A.length, B.length) > 4_000_000) return null; // the table of `shared` must fit in a Worker
  const inA = shared(L, A), inB = shared(L, B);
  let out = "", label = 0;
  for (const [i, x] of L.entries()) {
    const a = A[inA[i]], b = B[inB[i]];
    if (x.raw.startsWith("[") && x.key !== "[" && !fixed.test(x.raw)) return null;
    if (x.word) out += x.gap + (x.sure && (a?.sure || b?.sure) ? x.raw : doubt(x.raw));
    else if (x.raw === "[illegible]" || x.key === NA /* D1 */ || x.raw === a?.raw || x.raw === b?.raw || /^[^\p{L}\p{N}\p{S}\p{Pd}\[\]|]+$/u.test(x.raw)) out += x.gap + x.raw;
    else if (x.raw.startsWith("[redacted")) out += x.gap + "[illegible]"; // D2
    else if (x.key === "[" && x.raw !== "[") { label++; out += x.gap + x.raw; } // D3: the label opens …
    else if (x.raw === "]" && label) { label--; out += x.gap + "]"; } // … and closes
    else return null;
  }
  return out.trim();
}

function count(list: string[]) { const c = new Map<string, number>(); for (const w of list) c.set(w, (c.get(w) ?? 0) + 1); return c; }
const at = (c: Map<string, number>, w: string) => c.get(w) ?? 0;
const wordless = (text: string) => !atoms(text, true).some(x => x.word);

// page = the agreed text with ⟦n⟧ at each place. A place stays open (null) when the finished page would repeat or lose what the readings do not.
export function settle(page: string, sides: Side[], looks: Answer[], full: Side): Outcome[] {
  // ---- first pass: look-1, to the letter ----
  let a = held(full.a), b = held(full.b), base = held(page.replace(/⟦\d+⟧/g, " "));
  const text = looks.map((look, i) => look === null ? null : merged(sides[i], look));
  let own = text.map(t => held(t ?? "")), left = sides.map(side => held(side.a)), right = sides.map(side => held(side.b));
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

  // ---- second pass (D4): what look-1 left open on this page, read together ----
  const open = out.flatMap((o, i) => o ? [] : [i]);
  if (!open.length) return out;
  const second = new Set(open), guard = new Set<number>();
  const room = 4 * open.reduce((n, i) => n + Math.max(sides[i].a.length, sides[i].b.length), 0) + 1000;
  for (const i of open) {
    const look = looks[i], t = text[i] = look === null ? null : wider(sides[i], look, room), { a, b } = sides[i];
    out[i] = (() => {
      if (t === null) return null;
      // What both readings have at this place must stay here: "was not seen" never becomes "was seen" because the page has "not" elsewhere.
      const [inA, inB, inText] = [a, b, t].map(x => held(x, true, true));
      for (const [w, n] of inA) if (Math.min(n, at(inB, w)) > at(inText, w)) return null;
      const blanks = (text: string) => atoms(text, true).filter(x => x.key === NA).length, sureWord = (text: string) => atoms(text, true).some(x => x.word && x.sure);
      if (Math.min(blanks(a), blanks(b)) > blanks(t) || wordless(t) && sureWord(a) && sureWord(b)) return null;
      // A label both readings have stays, and a sign no reading has never enters.
      const has = (text: string, mark: RegExp) => (text.match(mark) ?? []).length, labels = [/\[stamp:/g, /\[handwritten:/g, /\[folio:/g];
      if (labels.some(kind => Math.min(has(a, kind), has(b, kind)) > has(t, kind)) || has(t, /[%#&]/g) > Math.max(has(a, /[%#&]/g), has(b, /[%#&]/g))) return null;
      // A new line inside a table row would put what follows in another column.
      if (t.includes("\n") && !(a + b).includes("\n") && page.split("\n").some(row => row.includes(`⟦${i + 1}⟧`) && row.includes("|"))) return null;
      if (wordless(t)) guard.add(i); // D5, tested with the page count; here it also binds a text that equals one reading
      if (flat(t) === flat(a)) return { answer: "a" };
      if (flat(t) === flat(b)) return { answer: "b" };
      const edge = loose(t);
      return t === "" || edge.includes("?") || ![loose(a), loose(b)].includes(edge) ? null : { answer: "text", text: t };
    })();
  }
  // From here on every count leaves the empty-field mark out (D1).
  a = held(full.a, false, true); b = held(full.b, false, true); base = held(page.replace(/⟦\d+⟧/g, " "), false, true);
  left = sides.map(side => held(side.a, false, true)); right = sides.map(side => held(side.b, false, true)); own = text.map(t => held(t ?? "", false, true));
  const sure = sides.map((s, i) => guard.has(i) ? [...new Set(atoms(s.a + "\n" + s.b, true).filter(x => x.word && x.sure).map(x => x.key))] : []);
  for (let changed = true; changed;) {
    changed = false;
    const now = new Map(base), add = (w: string, n: number) => now.set(w, at(now, w) + n);
    for (const [i, o] of out.entries()) for (const [w, n] of o ? own[i] : left[i]) add(w, o ? n : Math.min(n, at(right[i], w)));
    const fails = out.map((o, i) => !!o && (
      // D6: the page holds a word too often, and this place holds it more often than one of its readings does here;
      [...own[i]].some(([w, n]) => n && at(now, w) > Math.max(at(a, w), at(b, w)) && at(a, w) + at(b, w) > 0 && n > Math.min(at(left[i], w), at(right[i], w)))
      // D6: the page holds a word too seldom, and this place holds it less often than one of its readings does here;
      || [...left[i].keys(), ...right[i].keys()].some(w => at(now, w) < Math.min(at(a, w), at(b, w)) && at(own[i], w) < Math.max(at(left[i], w), at(right[i], w)))
      // D5: a wordless text here, and a sure word of this place is not on the page as often as in the reading that has it most.
      || sure[i].some(w => at(now, w) < Math.max(at(a, w), at(b, w)))));
    const first = fails.some((f, i) => f && second.has(i)); // D6: second-pass places open first, so nothing look-1 settled reopens for them
    for (const [i, f] of fails.entries()) if (f && (!first || second.has(i))) { out[i] = null; changed = true; }
  }
  return out;
}
