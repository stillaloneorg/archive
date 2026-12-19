export const rule = "layout-6";
export const W = 4_000_000;
export type Item = { a_start: number; a_end: number; b_start: number; b_end: number };
export type Choice = { span: Item; side: "A" | "B" } | { span: Item; text: string };
export type Token = { text: string; start: number; end: number; line: number; brk: boolean };
type Edit = "=" | "-" | "+";

// layout-3 C2: every test reads token text through this fold. Raw texts, spans and the agreed text are untouched.
// Its patterns hold no space, tab or line break, so folding a page and folding each token agree.
function glyph(text: string): string {
  return text.replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/[•∙⋅●◦▪‣·]/g, "•")
    .replace(/-{1,2}>|[⟶➔➝➞➜⇾]/g, "→").replace(/<-{1,2}|⟵/g, "←").replace(/=>|⟹/g, "⇒");
}

function byteWidth(point: number): number {
  if (point < 0x80) return 1;
  if (point < 0x800) return 2;
  return point < 0x10000 ? 3 : 4;
}

// D-7 steps 1–2
export function tokens(raw: string): Token[] {
  const page: Token[] = [];
  let offset = 0, byte = 0, line = 1, throughLastWord = 0;
  while (offset < raw.length) {
    const char = raw[offset];
    if (char === " " || char === "\t") {
      offset++;
      byte++;
    } else if (char === "\r" || char === "\n") {
      const length = char === "\r" && raw[offset + 1] === "\n" ? 2 : 1;
      if (throughLastWord) {
        page.push({ text: raw.slice(offset, offset + length), start: byte, end: byte + length, line, brk: true });
      }
      offset += length;
      byte += length;
      line++;
    } else {
      const start = byte, from = offset;
      do {
        const point = raw.codePointAt(offset)!;
        byte += byteWidth(point);
        offset += point > 0xffff ? 2 : 1;
      } while (offset < raw.length && !/[ \t\r\n]/.test(raw[offset]));
      page.push({ text: raw.slice(from, offset), start, end: byte, line, brk: false });
      throughLastWord = page.length;
    }
  }
  page.length = throughLastWord;
  return page;
}

// D-7 step 3
function predecessor(row: Int32Array, column: number, k: number, n: number, m: number): number {
  const down = column < row.length ? row[column] : -1;
  const left = column > 0 ? row[column - 1] : -1;
  const rightFits = left >= 0 && left < n;
  if (down >= 0 && down - k <= m && (!rightFits || down >= left + 1)) return column;
  return rightFits ? column - 1 : -1;
}

function traceback(trace: Int32Array[], n: number, m: number): Edit[] {
  const edits: Edit[] = [];
  let x = n, k = n - m;
  for (let d = trace.length - 1; d > 0; d--) {
    const column = (k + d) / 2;
    const row = trace[d - 1];
    const from = predecessor(row, column, k, n, m);
    const down = from === column;
    const start = row[from] + (down ? 0 : 1);
    while (x > start) {
      edits.push("=");
      x--;
    }
    edits.push(down ? "+" : "-");
    x = row[from];
    k += down ? 1 : -1;
  }
  while (x-- > 0) edits.push("=");
  return edits.reverse();
}

export function script(a: Token[], b: Token[]): Edit[] | null {
  const n = a.length, m = b.length;
  const left = a.map(t => glyph(t.text)), right = b.map(t => glyph(t.text));
  const trace: Int32Array[] = [];
  for (let d = 0; d * (n + m) <= W; d++) {
    const row = new Int32Array(d + 1).fill(-1);
    trace.push(row);
    for (let column = 0; column <= d; column++) {
      const k = 2 * column - d;
      let x = 0;
      if (d > 0) {
        const previous = trace[d - 1];
        const from = predecessor(previous, column, k, n, m);
        if (from < 0) continue;
        x = previous[from] + (from === column ? 0 : 1);
      }
      let y = x - k;
      while (x < n && y < m && a[x].brk === b[y].brk && (a[x].brk || left[x] === right[y])) {
        x++;
        y++;
      }
      row[column] = x;
      if (x === n && y === m) return traceback(trace, n, m);
    }
  }
  return null;
}

function spanStart(page: Token[], first: number): number {
  return page[first - 1]?.end ?? page[0]?.start ?? 0;
}

function spanEnd(page: Token[], after: number): number {
  return page[after]?.start ?? page[after - 1]?.end ?? 0;
}

// D-7 steps 4–6
function items(a: Token[], b: Token[], edits: Edit[]): Item[] {
  const result: Item[] = [];
  let x = 0, y = 0, i = 0, lastAnchor = 0, mayJoin = false;
  while (i < edits.length) {
    if (edits[i] === "=") {
      if (a[x].brk) mayJoin = false;
      x++;
      y++;
      i++;
      continue;
    }
    const firstA = x, firstB = y;
    let firstWord: Token | undefined;
    let breaksOnly = true;
    while (i < edits.length && edits[i] !== "=") {
      if (edits[i++] === "-") {
        const token = a[x++];
        if (!token.brk) {
          firstWord ??= token;
          breaksOnly = false;
        }
      } else if (!b[y++].brk) {
        breaksOnly = false;
      }
    }
    const anchor = mayJoin ? lastAnchor : firstWord?.line ??
      (firstA < x ? a[firstA].line : (a[firstA - 1] ?? a[firstA])?.line) ?? 1;
    mayJoin = !mayJoin && breaksOnly;
    if (anchor === lastAnchor) {
      const last = result[result.length - 1];
      last.a_end = spanEnd(a, x);
      last.b_end = spanEnd(b, y);
    } else {
      result.push({ a_start: spanStart(a, firstA), a_end: spanEnd(a, x),
        b_start: spanStart(b, firstB), b_end: spanEnd(b, y) });
    }
    lastAnchor = anchor;
  }
  return result;
}

// D-7 step 9
function lines(page: Token[]) {
  const result: { start: number; end: number }[] = [];
  let start = page[0]?.start, end = start;
  for (const token of page) {
    if (token.brk) {
      result.push({ start, end });
      start = end = token.end;
    } else {
      if (start === end) start = token.start;
      end = token.end;
    }
  }
  if (page.length) result.push({ start, end });
  return result;
}

function linePairs(a: Token[], b: Token[]): Item[] {
  const left = lines(a), right = lines(b);
  const count = Math.max(1, Math.min(left.length, right.length));
  return Array.from({ length: count }, (_, i) => ({
    a_start: left[i]?.start ?? 0,
    a_end: (i + 1 === count ? left.at(-1) : left[i])?.end ?? 0,
    b_start: right[i]?.start ?? 0,
    b_end: (i + 1 === count ? right.at(-1) : right[i])?.end ?? 0,
  }));
}

export function align(a: string, b: string): Item[] {
  const left = tokens(a), right = tokens(b);
  const edits = script(left, right);
  return edits ? items(left, right, edits) : linePairs(left, right);
}

// D-7 step 7.1
const checkbox = /[☐☑☒✓✔✗✘]|\[[ \t]*(?:[xX][ \t]*)?\]|\([ \t]*(?:[xX][ \t]*)?\)/;
type Passage = { part: Token[]; previous?: Token; next?: Token; excluded: boolean; checkbox: boolean; mark: boolean };

function hasExcludedSign(raw: string, from: number, text: string): boolean {
  // Through the glyph fold. Spans end between whole tokens, and the fold maps signs to signs, keeping a sign
  // at each edge of a run it shortens and never adding or dropping a digit, so a span has a sign beside a
  // digit in the folded text exactly when it has one in the raw text; only the sign classes change.
  if (/[\p{Sm}\p{Sc}]/u.test(glyph(text))) return true;
  // At the sign's position, look left or consume the sign and look right in the full page.
  const besideDigit = /(?<=\p{Nd}[ \t]*)|.[ \t]*\p{Nd}/uy;
  for (const sign of text.matchAll(/[\p{P}\p{S}]/gu)) {
    besideDigit.lastIndex = from + sign.index!;
    if (besideDigit.test(raw)) return true;
  }
  return false;
}

function spanReader(raw: string, page: Token[]) {
  let offset = 0, byte = 0, index = 0, depth = 0;
  function advance(target: number) {
    while (byte < target) {
      const point = raw.codePointAt(offset)!;
      if (point === 0x5b) depth++;
      if (point === 0x5d && depth > 0) depth--;
      if (point === 13 || point === 10) depth = 0;
      byte += byteWidth(point);
      offset += point > 0xffff ? 2 : 1;
    }
  }
  return (start: number, end: number): Passage => {
    advance(start);
    const from = offset;
    const inside = depth > 0 && offset < raw.length && raw[offset] !== "\r" && raw[offset] !== "\n";
    advance(end);
    const text = raw.slice(from, offset);
    const mark = inside || text.includes("[") || text.includes("]");
    const box = checkbox.test(text);
    while (index < page.length && page[index].end <= start) index++;
    const first = index;
    while (index < page.length && page[index].end <= end) index++;
    return { part: page.slice(first, index), previous: page[first - 1], next: page[index],
      excluded: mark || box || hasExcludedSign(raw, from, text), checkbox: box, mark };
  };
}

export function excluded(raw: string, start: number, end: number): boolean {
  return spanReader(raw, [])(start, end).excluded;
}

export function clause(raw: string, start: number, end: number): "checkbox" | "mark" | null {
  const hit = spanReader(raw, [])(start, end);
  if (hit.checkbox) return "checkbox";
  if (hit.mark) return "mark";
  return null;
}

// D-7 step 7.2
const hyphens = "-‐‑";
const dashes = hyphens + "‒–—―";
const innerPunctuation = "'‘’" + dashes;
const punctuation = new Set('.,;:!?¡¿…()"‚“”„«»‹›' + innerPunctuation);
const digit = /\p{Nd}/u;
const letterOrMark = /[\p{L}\p{M}]/u;
const hyphenEnding = new RegExp(`\\p{L}[${hyphens}]$`, "u");

function fold(word: string): string {
  const points = Array.from(word);
  let result = "";
  for (let i = 0; i < points.length;) {
    const point = points[i];
    if (!punctuation.has(point)) {
      const lower = point.toLowerCase();
      result += Array.from(lower).length === 1 ? lower : point;
      i++;
      continue;
    }
    const start = i;
    let hasInner = false;
    do {
      if (innerPunctuation.includes(points[i])) hasInner = true;
      i++;
    } while (punctuation.has(points[i]));
    const before = points[start - 1] ?? "", after = points[i] ?? "";
    if (digit.test(before) || digit.test(after) || (hasInner && letterOrMark.test(before) && letterOrMark.test(after))) {
      result += points.slice(start, i).join("");
    }
  }
  return result;
}

function equal(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((word, i) => word === b[i]);
}

function hasHyphenBreak({ part, previous }: Passage): boolean {
  return part.some((token, i) => token.brk && hyphenEnding.test((i ? part[i - 1] : previous)?.text ?? ""));
}

function mergedWords(part: Token[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < part.length; i++) {
    if (part[i].brk) continue;
    let word = part[i].text;
    while (part[i + 1]?.brk && part[i + 2] && !part[i + 2].brk && hyphenEnding.test(part[i].text)) {
      i += 2;
      word = word.slice(0, -1) + part[i].text;
    }
    words.push(word);
  }
  return words;
}

// layout-3 C1: an item the layout test leaves open settles when either side holds [? and the two sides'
// words, joined by single spaces with every [? and ?] removed, are equal; it takes the side whose doubt
// covers every character the other side doubts, at the same places, A first.
function doubt(a: Passage, b: Passage): "A" | "B" | "open" {
  const joined = (part: Token[]) => part.filter(t => !t.brk).map(t => t.text).join(" ");
  const ja = joined(a.part), jb = joined(b.part), plain = (j: string) => j.replace(/\[\?|\?\]/g, "");
  if (!ja.includes("[?") && !jb.includes("[?") || plain(ja) !== plain(jb)) return "open";
  const flags = (j: string) => {
    const f: boolean[] = [];
    let depth = 0;
    for (let i = 0; i < j.length; i++) {
      if (j.startsWith("[?", i)) { depth++; i++; continue; }
      if (j.startsWith("?]", i)) { depth = Math.max(0, depth - 1); i++; continue; }
      f.push(depth > 0);
    }
    return f;
  };
  const fa = flags(ja), fb = flags(jb);
  if (fa.length !== fb.length) return "open";
  if (fa.every((x, i) => x || !fb[i])) return "A";
  if (fb.every((x, i) => x || !fa[i])) return "B";
  return "open";
}

// layout-4: an item the doubt test leaves open settles when the two sides' words, joined by single spaces
// with marks, punctuation and doubt marks kept, are equal once lowercased, and one side holds a letter but
// no lowercase letter while the other holds one; it takes the side with no lowercase letter.
function capitals(a: Passage, b: Passage): "A" | "B" | "open" {
  const joined = (part: Token[]) => part.filter(t => !t.brk).map(t => t.text).join(" ");
  const lower = (j: string) => Array.from(j, p => Array.from(p.toLowerCase()).length === 1 ? p.toLowerCase() : p).join("");
  const ja = joined(a.part), jb = joined(b.part);
  if (lower(ja) !== lower(jb)) return "open";
  const caps = (j: string) => /\p{L}/u.test(j) && !/\p{Ll}/u.test(j), small = (j: string) => /\p{Ll}/u.test(j);
  if (caps(ja) && small(jb)) return "A";
  if (caps(jb) && small(ja)) return "B";
  return "open";
}

// layout-5: an item the capitals test leaves open settles when the two sides' words, joined by single spaces
// with line breaks left out, are equal once every space touching a square bracket is deleted (a space just
// before a [ or just after a ]); it takes the side with more such spaces, A on a tie.
function markSpacing(a: Passage, b: Passage): "A" | "B" | "open" {
  const joined = (part: Token[]) => part.filter(t => !t.brk).map(t => t.text).join(" ");
  const tight = (j: string) => j.replace(/ (?=\[)|(?<=\]) /g, "");
  const ja = joined(a.part), jb = joined(b.part);
  if (ja === jb || tight(ja) !== tight(jb)) return "open";
  return jb.length > ja.length ? "B" : "A";
}

function doubtOrCapitals(a: Passage, b: Passage): "A" | "B" | "open" {
  const side = doubt(a, b);
  if (side !== "open") return side;
  const caps = capitals(a, b);
  return caps === "open" ? markSpacing(a, b) : caps;
}

// D-7 steps 7.3–7.5
function decision(raw: Passage, other: Passage): "A" | "B" | "open" {
  const folded = (p: Passage): Passage => ({ ...p, part: p.part.map(t => ({ ...t, text: glyph(t.text) })),
    previous: p.previous && { ...p.previous, text: glyph(p.previous.text) } });
  const a = folded(raw), b = folded(other);
  const excluded = a.excluded || b.excluded;
  const word = excluded ? (text: string) => text : fold;
  const sequence = (part: Token[]) => part.map(t => t.brk ? "\n" : word(t.text)).filter(Boolean);
  const left = sequence(a.part), right = sequence(b.part);
  if (!excluded && equal(left, right)) return "A";

  const leftWords = left.filter(t => t !== "\n"), rightWords = right.filter(t => t !== "\n");
  const leftHyphen = hasHyphenBreak(a), rightHyphen = hasHyphenBreak(b);
  if (equal(leftWords, rightWords)) return rightHyphen && !leftHyphen ? "B" : "A";
  if (leftHyphen === rightHyphen) return doubtOrCapitals(a, b);
  const merged = mergedWords(leftHyphen ? a.part : b.part).map(word).filter(Boolean);
  if (!equal(merged, leftHyphen ? rightWords : leftWords)) return doubtOrCapitals(a, b);
  return leftHyphen ? "A" : "B";
}

// layout-6: only switch an item already settled to A. Each dash word in A must have its own byte-identical
// match in B, so a moved dash cannot supply an insertion. Even with an exact match, reject a second dash
// touching the gap on either side. A break token separates the gap from dashes on other lines.
const dashWord = /^[-‐‑‒–—―]+$/, dash = /[-‐‑‒–—―−]/;

export function compare(a: string, b: string): { open: Item[]; fromB: Item[] } {
  const left = tokens(a), right = tokens(b);
  const edits = script(left, right);
  if (!edits) return { open: linePairs(left, right), fromB: [] };
  const readA = spanReader(a, left), readB = spanReader(b, right);
  let x = 0, y = 0, exact = true;
  for (const edit of edits) {
    if (edit !== "+" && dash.test(left[x].text) && (edit === "-" || left[x].text !== right[y].text)) exact = false;
    if (edit !== "+") x++;
    if (edit !== "-") y++;
  }
  const open: Item[] = [], fromB: Item[] = [];
  for (const item of items(left, right, edits)) {
    const inA = readA(item.a_start, item.a_end), inB = readB(item.b_start, item.b_end);
    let side = decision(inA, inB);
    if (side === "A" && exact && !inA.part.length && inB.part.length === 1
      && !inB.part[0].brk && dashWord.test(inB.part[0].text)
      && !dash.test(inA.previous?.text.at(-1) ?? "") && !dash.test(inA.next?.text[0] ?? "")) side = "B";
    if (side === "B") fromB.push(item);
    if (side === "open") open.push(item);
  }
  return { open, fromB };
}

// D-7 step 8
export function normalize(text: string): string {
  const result: string[] = [];
  let afterWord = false;
  for (const token of tokens(text)) {
    if (afterWord && !token.brk) result.push(" ");
    result.push(token.brk ? "\n" : token.text);
    afterWord = !token.brk;
  }
  return result.join("");
}

export function agreedText(a: string, b: string, choices: Choice[]): string {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  // Keep byte offsets while preventing a splice from turning two breaks into one CRLF.
  let result = encoder.encode(a.replace(/\r(?!\n)/g, "\n"));
  const originalB = encoder.encode(b.replace(/\r(?!\n)/g, "\n"));
  for (const choice of [...choices].sort((x, y) => x.span.a_start - y.span.a_start).reverse()) {
    const { span } = choice;
    let part: Uint8Array;
    if ("text" in choice) {
      const old = decoder.decode(result.subarray(span.a_start, span.a_end));
      const lead = old.match(/^[ \t\r\n]*/)![0];
      const trail = old.slice(lead.length).match(/[ \t\r\n]*$/)![0];
      part = encoder.encode((lead || " ") + choice.text + (trail || " "));
    } else {
      if (choice.side === "A") continue;
      part = originalB.subarray(span.b_start, span.b_end);
    }
    const next = new Uint8Array(result.length - (span.a_end - span.a_start) + part.length);
    next.set(result.subarray(0, span.a_start));
    next.set(part, span.a_start);
    next.set(result.subarray(span.a_end), span.a_start + part.length);
    result = next;
  }
  return normalize(decoder.decode(result));
}

export type Closed = {
  a_start: number; a_end: number; b_start: number; b_end: number;
  status: "decided" | "returned"; answer: "a" | "b" | "text" | "neither"; text: string | null;
};

export function settledText(a: string, b: string, given: string, lines: Closed[]): { text: string; passages: { line: number; text: string }[] } {
  if (given !== rule) throw new Error("comparison rule differs");
  const { open, fromB } = compare(a, b);
  const key = (span: Item) => [span.a_start, span.a_end, span.b_start, span.b_end].join(":");
  const items = new Set(open.map(key));
  const decided = new Set<string>();
  const choices: Choice[] = fromB.map(span => ({ span, side: "B" }));
  for (const line of lines) {
    if (line.status === "returned") continue;
    const span = key(line);
    if (!items.has(span)) throw new Error("decision matches no open item: " + span);
    if (decided.has(span)) throw new Error("duplicate final decision: " + span);
    if (line.answer === "text") {
      if (typeof line.text !== "string" || line.text.length === 0) throw new Error("typed answer text missing: " + span);
      choices.push({ span: line, text: line.text });
    } else if (line.answer === "a" || line.answer === "b") {
      choices.push({ span: line, side: line.answer === "a" ? "A" : "B" });
    } else {
      throw new Error("final decision answer missing or invalid: " + span);
    }
    decided.add(span);
  }
  if (decided.size !== items.size) throw new Error("final decision missing for open item");
  const text = agreedText(a, b, choices);
  return { text, passages: text.split("\n").flatMap((text, i) => text === "" ? [] : [{ line: i + 1, text }]) };
}
