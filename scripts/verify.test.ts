import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const fixtures = resolve(root, "test/fixtures");
const verifier = resolve(root, "scripts/verify.ts");
const document = "br/br-test/INVENTED.0.0.1/d001";
const folder = "br/br-test/INVENTED.0.0.1";
const auditFile = document + ".audit.json";
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const fixtureAudit = JSON.parse(readFileSync(resolve(fixtures, auditFile), "utf8"));
const textLines = new Set<string>();
for (const name of readdirSync(resolve(fixtures, folder)).filter(name => name.endsWith(".md"))) {
  for (const line of readFileSync(resolve(fixtures, folder, name), "utf8").split(/\r?\n/)) {
    if (line.trim()) textLines.add(line);
  }
}
for (const block of fixtureAudit.english.blocks) {
  for (const key of ["a", "b", "arbiter", "question", "text"]) {
    for (const line of (block[key] ?? "").split("\n")) if (line.trim()) textLines.add(line);
  }
}
for (const page of fixtureAudit.pages) for (const choice of page.choices) {
  if (choice.text) textLines.add(choice.text);
}

function copy(t: { after: (fn: () => void) => void }) {
  // Keep every temporary write inside the archive checkout.
  const dir = mkdtempSync(resolve(root, "test/.verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(fixtures, dir, { recursive: true });
  return dir;
}
function editJson(dir: string, path: string, change: (value: any) => void) {
  const target = resolve(dir, path), value = JSON.parse(readFileSync(target, "utf8"));
  change(value);
  writeFileSync(target, JSON.stringify(value));
}
function editAudit(dir: string, change: (value: any) => void) { editJson(dir, auditFile, change); }
function run(dir: string, args = [document]) {
  const result = spawnSync(process.execPath, [verifier, ...args], { cwd: dir, encoding: "utf8" });
  assert.ifError(result.error);
  for (const line of (result.stdout + result.stderr).split("\n")) {
    for (const text of textLines) assert.ok(!line.includes(text), "verifier leaked fixture text");
  }
  return result;
}
function rejected(dir: string, code: number, check: string, path: string, args?: string[]) {
  const result = run(dir, args);
  assert.equal(result.status, code);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith(`FAIL ${check}: ${path} `), result.stderr);
  assert.equal(result.stderr.split("\n").length, 2, "one diagnostic line only");
  return result;
}
function thirdReading(dir: string, page = 0) {
  const text = "Third reading: é\n=== p002 ===\nEvidence only.";
  editAudit(dir, a => {
    a.readers.r6 = { ...a.readers.r1, model: "third-model" };
    a.pages[page].raw.push({ reader: "r6", bytes: Buffer.byteLength(text), sha256: hash(text) });
  });
  writeFileSync(resolve(dir, document + ".raw-3.md"), `=== p00${page + 1} ===\n${text}\n`);
}

test("a partial third reading is evidence only for reader settlement", t => {
  for (const page of [0]) for (const answer of ["a", "b"]) {
    const dir = copy(t), colour = answer === "a" ? "azul" : "verde";
    thirdReading(dir, page);
    editAudit(dir, a => {
      const choice = a.pages[0].choices[0];
      delete choice.by; delete choice.text;
      choice.reader = "r6"; choice.answer = answer;
      a.english.blocks[0].sha256 = hash(`Papel cobre\n=== p002 ===\nCor ${colour}`);
    });
    const path = resolve(dir, document + ".md");
    writeFileSync(path, readFileSync(path, "utf8").replace("prata", colour));
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
  }
});

test("a choice reader must be its page's third reader", t => {
  for (const invalid of ["no third reading", "third reading on another page", "first reader"]) {
    const dir = copy(t);
    if (invalid === "third reading on another page") thirdReading(dir, 1);
    if (invalid === "first reader") thirdReading(dir, 0);
    editAudit(dir, a => {
      const choice = a.pages[0].choices[0];
      delete choice.by; delete choice.text;
      choice.reader = invalid === "first reader" ? "r1" : "r6"; choice.answer = "a";
      if (invalid === "no third reading") a.readers.r6 = { ...a.readers.r1, model: "third-model" };
    });
    rejected(dir, 1, "settlement", auditFile);
  }
});

test("English readers must be listed in the audit's readers", t => {
  for (const field of ["reader", "check", "array"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0];
      if (field === "reader") { delete block.by; delete block.text; block.reader = "r9"; block.answer = "a"; }
      else if (field === "check") block.check = { reader: "r9", answer: "cannot_tell", reason: "Unclear." };
      else { a.readers = []; block.check = { reader: "length", answer: "cannot_tell", reason: "Unclear." }; }
    });
    rejected(dir, 1, "english decision", auditFile);
  }
});

test("a missing required third reading fails structure", t => {
  const dir = copy(t);
  thirdReading(dir);
  unlinkSync(resolve(dir, document + ".raw-3.md"));
  rejected(dir, 1, "structure", document + ".raw-3.md");
});

test("a stray third reading fails structure", t => {
  const dir = copy(t);
  writeFileSync(resolve(dir, document + ".raw-3.md"), "");
  rejected(dir, 1, "structure", document + ".raw-3.md");
});

for (const [field, check] of [["bytes", "raw framing"], ["sha256", "raw sha256"]]) {
  test(`third reading ${field} mismatch names the file and page`, t => {
    const dir = copy(t);
    thirdReading(dir);
    editAudit(dir, a => {
      if (field === "bytes") a.pages[0].raw[2].bytes--;
      else a.pages[0].raw[2].sha256 = "0".repeat(64);
    });
    const result = rejected(dir, 1, check, document + ".raw-3.md");
    assert.ok(result.stderr.endsWith("p001\n"));
  });
}

test("third reading sections for unchecked pages fail raw framing", t => {
  for (const page of [0, 1]) {
    const dir = copy(t), path = resolve(dir, document + ".raw-3.md");
    thirdReading(dir, page);
    const checked = readFileSync(path), unchecked = Buffer.from(`=== p00${2 - page} ===\n\n`);
    writeFileSync(path, Buffer.concat(page === 0 ? [checked, unchecked] : [unchecked, checked]));
    const result = rejected(dir, 1, "raw framing", document + ".raw-3.md");
    assert.ok(result.stderr.endsWith(`p00${page + 1}\n`));
  }
});

test("third reading bytes require fatal UTF-8 decoding", t => {
  const dir = copy(t), text = Buffer.from([0xff]);
  thirdReading(dir);
  editAudit(dir, a => { a.pages[0].raw[2].bytes = text.length; a.pages[0].raw[2].sha256 = hash(text); });
  writeFileSync(resolve(dir, document + ".raw-3.md"), Buffer.concat([Buffer.from("=== p001 ===\n"), text, Buffer.from("\n")]));
  const result = rejected(dir, 1, "raw sha256", document + ".raw-3.md");
  assert.ok(result.stderr.endsWith("p001\n"));
});

test("reader settlement rejects invalid decision fields", t => {
  for (const invalid of ["by", "text answer", "text field", "empty reader", "non-string reader"]) {
    const dir = copy(t);
    thirdReading(dir);
    editAudit(dir, a => {
      const choice = a.pages[0].choices[0];
      choice.reader = "r6";
      if (invalid === "by") { choice.answer = "a"; delete choice.text; }
      else {
        delete choice.by;
        if (invalid !== "text answer") choice.answer = "a";
        if (invalid !== "text answer" && invalid !== "text field") delete choice.text;
        if (invalid === "empty reader") choice.reader = "";
        if (invalid === "non-string reader") choice.reader = 6;
      }
    });
    rejected(dir, 1, "settlement", auditFile);
  }
});

test("English reader decisions select a, b or arbiter", t => {
  for (const answer of ["a", "b", "arbiter"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0];
      delete block.by; delete block.text;
      block.reader = "r5"; block.answer = answer;
    });
    const text = fixtureAudit.english.blocks[0][answer];
    writeFileSync(resolve(dir, document + ".en.md"), `=== p001 ===\n<!-- l1-l3 -->\n${text}\n\n=== p002 ===\n`);
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("English reader decisions reject text answers and checks", t => {
  for (const invalid of ["text answer", "check"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0];
      delete block.by;
      block.reader = "r5";
      if (invalid === "check") {
        block.answer = "a";
        block.check = { reader: "r4", answer: "cannot_tell", reason: "Unclear." };
      }
    });
    rejected(dir, 1, "english decision", auditFile);
  }
});

test("English flagged decisions require fields and exactly one person or reader", t => {
  for (const invalid of ["both", "neither", "empty reader", "non-string reader", "question", "answer", "lang"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0];
      block.answer = "a"; delete block.text;
      if (invalid === "both") block.reader = "r5";
      else if (invalid === "neither") delete block.by;
      else if (invalid.endsWith("reader")) {
        delete block.by;
        block.reader = invalid === "empty reader" ? "" : 6;
      } else block[invalid] = "";
      block.arbiter_receipt = hash(JSON.stringify([block.arbiter, block.question]));
    });
    rejected(dir, 1, "english decision", auditFile);
  }
});

test("English person decisions accept cannot-tell checks counted in code points", t => {
  for (const reason of ["?", "😀".repeat(500)]) {
    const dir = copy(t);
    editAudit(dir, a => {
      a.english.blocks[0].check = { reader: "r5", answer: "cannot_tell", reason };
    });
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("English person decisions reject malformed cannot-tell checks", t => {
  for (const invalid of ["long reason", "empty reason", "non-string reason", "answer", "reader", "extra", "missing", "null"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const check: any = { reader: "r5", answer: "cannot_tell", reason: "Unclear." };
      if (invalid === "long reason") check.reason = "😀".repeat(501);
      if (invalid === "empty reason") check.reason = "";
      if (invalid === "non-string reason") check.reason = 6;
      if (invalid === "answer") check.answer = "a";
      if (invalid === "reader") check.reader = "";
      if (invalid === "extra") check.extra = true;
      if (invalid === "missing") delete check.reason;
      a.english.blocks[0].check = invalid === "null" ? null : check;
    });
    rejected(dir, 1, "english decision", auditFile);
  }
});

test("unflagged English blocks refuse all decision fields", t => {
  for (const field of ["question", "answer", "by", "reader", "lang", "check", "text"]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0], value = block[field] ?? "r5";
      for (const key of ["question", "answer", "by", "reader", "lang", "check", "text"]) delete block[key];
      block[field] = value;
      block.arbiter_receipt = hash(JSON.stringify([block.arbiter, block.question ?? null]));
    });
    rejected(dir, 1, "english decision", auditFile);
  }
});

test("shared fixture verifies without local scans", t => {
  const result = run(copy(t));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `scan fingerprints not checked\nOK ${document}\n`);
});

test("a document without a description still verifies", t => {
  const dir = copy(t);
  unlinkSync(resolve(dir, document + ".description.md"));
  assert.equal(run(dir).status, 0);
});

for (const [name, pattern, replacement] of [
  ["a description resource naming another document fails structure", /^(resource: .*\/)d001"$/m, '$1d002"'],
  ["a changed description type fails structure", /^type: .*$/m, 'type: "Other"'],
  ["description sources without the document text fail structure", /^sources: .*$/m, 'sources: ["file.yaml"]'],
] as const) {
  test(name, t => {
    const dir = copy(t), path = resolve(dir, document + ".description.md");
    const original = readFileSync(path, "utf8"), changed = original.replace(pattern, replacement);
    assert.notEqual(changed, original);
    writeFileSync(path, changed);
    rejected(dir, 1, "structure", document + ".description.md");
  });
}

test("description sources and dates in the OKF 0.2 form verify, and a broken entry fails structure", t => {
  const dir = copy(t), path = resolve(dir, document + ".description.md"), original = readFileSync(path, "utf8");
  const form = (sources: unknown, generated: unknown) => original.replace(/^sources: .*$/m, "sources: " + JSON.stringify(sources))
    .replace(/^generated: .*$/m, "generated: " + JSON.stringify(generated));
  const sources = [{ resource: "d001.md" }, { resource: "file.yaml" }];
  const generated = { by: "process:stillalone-desk", at: "2026-12-23T12:00:00Z" };
  writeFileSync(path, form(sources, generated));
  assert.equal(run(dir).status, 0);
  for (const [s, g] of [
    [[], generated], [[{ resource: "file.yaml" }], generated], [[...sources, { title: "No resource" }], generated],
    [[...sources, null], generated], [["d001.md", { resource: "file.yaml" }], generated],
    [sources, { by: "process:stillalone-desk" }], [sources, { at: generated.at }], [sources, null],
    [sources, { ...generated, at: "23 December 2026" }], [sources, { ...generated, at: "2026-13-45T12:00:00Z" }],
  ]) {
    writeFileSync(path, form(s, g));
    rejected(dir, 1, "structure", document + ".description.md");
  }
});

test("invalid description front matter fails structure", t => {
  const dir = copy(t), path = resolve(dir, document + ".description.md");
  const original = readFileSync(path, "utf8");
  for (const changed of [
    original.replace(/^title: .*$/m, "invalid front matter"),
    original.replace(/^title: .*$/m, "title: unquoted"),
    original.replace(/^---\n/, ""),
    original.replace(/\n---\n/, "\n"),
  ]) {
    assert.notEqual(changed, original);
    writeFileSync(path, changed);
    rejected(dir, 1, "structure", document + ".description.md");
  }
});

test("d001.other.md still fails the allow-list", t => {
  const dir = copy(t);
  writeFileSync(resolve(dir, document + ".other.md"), "");
  rejected(dir, 1, "structure", document + ".other.md");
});

for (const [suffix, check] of [[".md", "original"], [".en.md", "english"], [".raw-2.md", "raw sha256"]]) {
  test(`one changed character in d001${suffix} fails ${check}`, t => {
    const dir = copy(t), target = resolve(dir, document + suffix);
    const bytes = readFileSync(target);
    // Change text, keeping markers, lengths and framing intact.
    bytes[bytes.indexOf(Buffer.from(suffix === ".en.md" ? "Copper" : "Papel"))] ^= 1;
    writeFileSync(target, bytes);
    const result = rejected(dir, 1, check, document + suffix);
    if (suffix === ".raw-2.md") assert.ok(result.stderr.endsWith("p001\n"));
  });
}

for (const [suffix, check] of [[".md", "original"], [".en.md", "english"]]) {
  test(`one byte appended to d001${suffix} fails ${check}`, t => {
    const dir = copy(t), path = resolve(dir, document + suffix);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
    rejected(dir, 1, check, document + suffix);
  });
}

test("one changed payload byte in d001.raw-1.md fails raw sha256", t => {
  const dir = copy(t), path = resolve(dir, document + ".raw-1.md");
  const bytes = readFileSync(path), offset = Buffer.byteLength("=== p001 ===\n");
  assert.ok(bytes[offset] >= 65 && bytes[offset] <= 90, "first payload byte is a letter");
  bytes[offset] ^= 1;
  writeFileSync(path, bytes);
  const result = rejected(dir, 1, "raw sha256", document + ".raw-1.md");
  assert.ok(result.stderr.endsWith("p001\n"));
});

test("only a changed b receipt fails english receipt", t => {
  const dir = copy(t);
  editAudit(dir, a => {
    const block = a.english.blocks[0];
    block.b_receipt = (block.b_receipt[0] === "0" ? "1" : "0") + block.b_receipt.slice(1);
  });
  rejected(dir, 1, "english receipt", auditFile);
});

test("an unused English draft still needs its receipt", t => {
  const dir = copy(t);
  editAudit(dir, a => { assert.equal(a.english.blocks[0].answer, "text"); a.english.blocks[0].a = "X" + a.english.blocks[0].a.slice(1); });
  const result = rejected(dir, 1, "english receipt", auditFile);
  assert.ok(result.stderr.endsWith("br-test/INVENTED.0.0.1/p001/l1\n"));
});

test("the arbiter question is included in its receipt", t => {
  const dir = copy(t);
  editAudit(dir, a => { const b = a.english.blocks[0]; b.question = "X" + b.question.slice(1); });
  rejected(dir, 1, "english receipt", auditFile);
});

test("a missing raw file exits 2", t => {
  const dir = copy(t);
  unlinkSync(resolve(dir, document + ".raw-1.md"));
  rejected(dir, 2, "raw framing", document + ".raw-1.md");
});

test("an unknown comparison rule exits 2", t => {
  const dir = copy(t);
  editAudit(dir, a => { a.pages[0].rule = "layout-9"; });
  rejected(dir, 2, "rule", auditFile);
});

for (const language of ["en", "EN-gb"]) {
  test(`English project ${language} refuses an English file`, t => {
    const dir = copy(t);
    editAudit(dir, a => { a.language = language; delete a.english; });
    rejected(dir, 1, "structure", document + ".en.md");
  });
}

test("an English project verifies without English evidence", t => {
  const dir = copy(t);
  editAudit(dir, a => { a.language = "EN-gb"; delete a.english; });
  unlinkSync(resolve(dir, document + ".en.md"));
  assert.equal(run(dir).status, 0);
});

test("an english project refuses retained english evidence without an english file", t => {
  const dir = copy(t);
  editAudit(dir, a => { a.language = "en"; });
  unlinkSync(resolve(dir, document + ".en.md"));
  rejected(dir, 1, "structure", auditFile);
});

test("extra document files fail the allow-list", t => {
  const dir = copy(t);
  writeFileSync(resolve(dir, document + ".extra.md"), "");
  rejected(dir, 1, "structure", document + ".extra.md");
});

test("invalid manifest JSON fails structure without quoting it", t => {
  const dir = copy(t);
  writeFileSync(resolve(dir, folder, "file.yaml"), "{" + fixtureAudit.english.blocks[0].a);
  rejected(dir, 1, "structure", folder + "/file.yaml");
});

test("the document must be in the cut", t => {
  const dir = copy(t);
  editJson(dir, folder + "/file.yaml", a => { a.cut = []; });
  rejected(dir, 1, "structure", folder + "/file.yaml");
});

test("audit pages follow manifest positions in order", t => {
  const dir = copy(t);
  editAudit(dir, a => { a.pages.reverse(); });
  rejected(dir, 1, "structure", auditFile);
});

test("manifest positions cover the whole cut", t => {
  const dir = copy(t);
  editJson(dir, folder + "/file.yaml", a => { a.pages[1].position = 3; });
  rejected(dir, 1, "structure", folder + "/file.yaml");
});

test("manifest pages in the document range must publish text", t => {
  const dir = copy(t);
  editJson(dir, folder + "/file.yaml", a => { a.pages[0].text = "held"; });
  rejected(dir, 1, "structure", folder + "/file.yaml");
});

test("raw framing rejects trailing bytes", t => {
  const dir = copy(t), path = resolve(dir, document + ".raw-1.md");
  writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("\n")]));
  rejected(dir, 1, "raw framing", document + ".raw-1.md");
});

test("raw framing requires a newline after each page", t => {
  const dir = copy(t), path = resolve(dir, document + ".raw-1.md");
  const bytes = readFileSync(path);
  const offset = Buffer.byteLength("=== p001 ===\n") + fixtureAudit.pages[0].raw[0].bytes;
  bytes[offset] = 88;
  writeFileSync(path, bytes);
  rejected(dir, 1, "raw framing", document + ".raw-1.md");
});

for (const decision of ["missing", "unmatched", "duplicate"]) {
  test(`${decision} original decision fails settlement`, t => {
    const dir = copy(t);
    editAudit(dir, a => {
      const choices = a.pages[0].choices;
      if (decision === "missing") choices.pop();
      if (decision === "unmatched") choices[0].a[0]++;
      if (decision === "duplicate") choices.push(choices[0]);
    });
    rejected(dir, 1, "settlement", auditFile);
  });
}

test("an original decision without a person or a reader fails settlement", t => {
  for (const by of [undefined, ""]) {
    const dir = copy(t);
    editAudit(dir, a => { a.pages[0].choices[0].by = by; });
    rejected(dir, 1, "settlement", auditFile);
  }
});

test("an empty English translation fails its decision", t => {
  for (const flagged of [true, false]) {
    const dir = copy(t);
    editAudit(dir, a => {
      const block = a.english.blocks[0];
      if (flagged) { block.text = ""; return; }
      for (const field of ["question", "answer", "by", "lang", "text"]) delete block[field];
      block.arbiter = "";
      block.arbiter_receipt = hash(JSON.stringify(["", null]));
    });
    writeFileSync(resolve(dir, document + ".en.md"), "=== p001 ===\n<!-- l1-l3 -->\n\n\n=== p002 ===\n");
    rejected(dir, 1, "english decision", auditFile);
  }
});

// Page 1 with two places, "cobre" or "cedro" and "azul" or "verde", settled as given; its choices are listed last place first.
type Settled = { answer: string; text?: string; reader?: string; by?: string };
const looked: Settled = { answer: "text", text: "[?cobra?]", reader: "r6" };
const person: Settled = { answer: "text", text: "prata", by: "linen_settler" };
function lookCopy(t: { after: (fn: () => void) => void }, json = '["cobra",null]', first = looked, second = person, look = "look-1") {
  const dir = copy(t), path = resolve(dir, document + ".raw-2.md");
  const other = "Papel cedro\n=== p002 ===\nCor verde\n";
  writeFileSync(path, readFileSync(path, "utf8").replace("cobre", "cedro"));
  writeFileSync(resolve(dir, document + ".raw-3.md"), `=== p001 ===\n${json}\n`);
  const words = [first.text ?? (first.answer === "a" ? "cobre" : "cedro"), second.text ?? (second.answer === "a" ? "azul" : "verde")];
  const original = resolve(dir, document + ".md");
  writeFileSync(original, readFileSync(original, "utf8").replace("cobre", words[0]).replace("prata", words[1]));
  editAudit(dir, a => {
    const page = a.pages[0];
    a.readers.r6 = { ...a.readers.r1, model: "third-model" };
    page.look = look;
    page.raw[1].sha256 = hash(other);
    page.raw.push({ reader: "r6", bytes: Buffer.byteLength(json), sha256: hash(json) });
    page.choices = [{ a: page.choices[0].a, b: page.choices[0].b, ...second }, { a: [5, 11], b: [5, 11], ...first }];
    a.english.blocks[0].sha256 = hash(`Papel ${words[0]}\n=== p002 ===\nCor ${words[1]}`);
  });
  return dir;
}

test("a page with a look replays each place it closes and leaves the others to a person", t => {
  for (const dir of [
    lookCopy(t),
    lookCopy(t, '["cobre","verde"]', { answer: "a", reader: "r6" }, { answer: "b", reader: "r6" }),
    lookCopy(t, undefined, undefined, undefined, "look-2"),
    lookCopy(t, '["cobre","verde"]', { answer: "a", reader: "r6" }, { answer: "b", reader: "r6" }, "look-2"),
  ]) {
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("a page replays with the look it names: look-2 closes a place look-1 leaves open", t => {
  const json = '["[stamp: cobre]",null]', stamped = { answer: "text", text: "[stamp: cobre]", reader: "r6" };
  const result = run(lookCopy(t, json, stamped, person, "look-2"));
  assert.equal(result.status, 0, result.stderr);
  rejected(lookCopy(t, json, stamped, person, "look-1"), 1, "settlement", auditFile);
  const byHand = { ...stamped, reader: undefined, by: "linen_settler" };
  rejected(lookCopy(t, json, byHand, person, "look-2"), 1, "settlement", auditFile);
});

test("a look is read from its own page's third reading", t => {
  const dir = copy(t);
  editAudit(dir, a => {
    a.readers.r6 = { ...a.readers.r1, model: "third-model" };
    a.pages[1].look = "look-1";
    a.pages[1].raw.push({ reader: "r6", bytes: 2, sha256: hash("[]") });
  });
  writeFileSync(resolve(dir, document + ".raw-3.md"), "=== p002 ===\n[]\n");
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, ...args] of [
  ["one altered letter in a look", '["cobro",null]'],
  ["one altered letter in a choice's text", undefined, { ...looked, text: "[?cobro?]" }],
  ["a reader's choice where the look leaves the place open", undefined, undefined, { answer: "a", reader: "r6" }],
  ["a person's choice where the look closes the place", undefined, { answer: "text", text: "[?cobra?]", by: "linen_settler" }],
  ["a missing place", '["cobra"]'],
  ["an extra place", '["cobra",null,null]'],
  ["a place that is neither a string nor null", '["cobra",0]'],
  ["JSON that is not canonical", '["cobra", null]'],
  ["a third reading that is not JSON", "cobra"],
] as [string, string?, Settled?, Settled?][]) {
  test(`${name} fails settlement`, t => {
    const [json, first, second] = args;
    for (const look of ["look-1", "look-2"]) rejected(lookCopy(t, json, first, second, look), 1, "settlement", auditFile);
  });
}

test("a look needs a third reading, and a reader's text needs a look", t => {
  const without = lookCopy(t);
  editAudit(without, a => { delete a.pages[0].look; });
  rejected(without, 1, "settlement", auditFile);
  const alone = copy(t);
  editAudit(alone, a => { a.pages[0].look = "look-1"; });
  rejected(alone, 1, "settlement", auditFile);
});

test("an unknown look rule, or a rule of the other kind, exits 2", t => {
  for (const [field, name] of [["look", "look-9"], ["look", "layout-2"], ["look", null], ["rule", "look-1"]] as const) {
    const dir = lookCopy(t);
    editAudit(dir, a => { a.pages[0][field] = name; });
    rejected(dir, 2, "rule", auditFile);
  }
});

test("English source pages pin settlement timestamps", t => {
  const dir = copy(t);
  editAudit(dir, a => { a.english.source_pages[0].settled_at++; });
  rejected(dir, 1, "english source", auditFile);
});

for (const field of ["id", "lines", "sha256", "count"]) {
  test(`English source block ${field} must match`, t => {
    const dir = copy(t);
    editAudit(dir, a => {
      const b = a.english.blocks[0];
      if (field === "id") b.id += "x";
      if (field === "lines") b.lines[1]++;
      if (field === "sha256") b.sha256 = "0".repeat(64);
      if (field === "count") a.english.blocks.push(b);
    });
    rejected(dir, 1, "english blocks", auditFile);
  });
}

test("English flag fields must appear together", t => {
  const dir = copy(t);
  editAudit(dir, a => { delete a.english.blocks[0].lang; });
  rejected(dir, 1, "english decision", auditFile);
});

test("English selection honours a, b, arbiter and unflagged arbitration", t => {
  const dir = copy(t);
  for (const answer of ["a", "b", "arbiter", "unflagged"]) {
    const block = structuredClone(fixtureAudit.english.blocks[0]);
    if (answer === "unflagged") {
      for (const field of ["question", "answer", "by", "lang", "text"]) delete block[field];
      block.arbiter_receipt = hash(JSON.stringify([block.arbiter, null]));
    } else block.answer = answer;
    editAudit(dir, a => { a.english.blocks = [block]; });
    const text = answer === "unflagged" ? block.arbiter : block[answer];
    writeFileSync(resolve(dir, document + ".en.md"), `=== p001 ===\n<!-- l1-l3 -->\n${text}\n\n=== p002 ===\n`);
    assert.equal(run(dir).status, 0, answer);
  }
  editAudit(dir, a => {
    a.english.blocks[0] = structuredClone(fixtureAudit.english.blocks[0]);
    a.english.blocks[0].answer = "other";
  });
  rejected(dir, 1, "english decision", auditFile);
});

test("English blocks stop at four lines and at blank lines", t => {
  const dir = copy(t), source = "One\nTwo\nThree\nFour\nFive\n\nSix";
  const raw = `=== p001 ===\n${source}\n=== p002 ===\n\n`;
  for (const suffix of [".raw-1.md", ".raw-2.md"]) writeFileSync(resolve(dir, document + suffix), raw);
  writeFileSync(resolve(dir, document + ".md"), "=== p001 ===\n" + source.split("\n").map((line, i) =>
    line ? `${line}  <!-- l${i + 1} -->\n` : "\n").join("") + "=== p002 ===\n\n");
  const specs = [
    { lines: [1, 4], text: "One\nTwo\nThree\nFour" },
    { lines: [5, 5], text: "Five" },
    { lines: [7, 7], text: "Six" },
  ];
  editAudit(dir, a => {
    a.pages[0].choices = [];
    for (const raw of a.pages[0].raw) { raw.bytes = Buffer.byteLength(source); raw.sha256 = hash(source); }
    a.english.blocks = specs.map(({ lines, text }) => ({
      id: `br-test/INVENTED.0.0.1/p001/l${lines[0]}`, lines, sha256: hash(text),
      a: text, b: text, arbiter: text,
      a_receipt: hash(JSON.stringify([text, null])), b_receipt: hash(JSON.stringify([text, null])),
      arbiter_receipt: hash(JSON.stringify([text, null])),
    }));
  });
  writeFileSync(resolve(dir, document + ".en.md"), "=== p001 ===\n" + specs.map(({ lines: [first, last], text }) =>
    `<!-- l${first}${first === last ? "" : "-l" + last} -->\n${text}\n\n`).join("") + "=== p002 ===\n");
  assert.equal(run(dir).status, 0);
});

test("an empty document renders markers and has no translators or arbiter", t => {
  const dir = copy(t);
  const raw = "=== p001 ===\n\n=== p002 ===\n\n";
  for (const suffix of [".raw-1.md", ".raw-2.md", ".md"]) writeFileSync(resolve(dir, document + suffix), raw);
  writeFileSync(resolve(dir, document + ".en.md"), "=== p001 ===\n=== p002 ===\n");
  editAudit(dir, a => {
    for (const page of a.pages) {
      for (const raw of page.raw) { raw.bytes = 0; raw.sha256 = hash(""); }
      page.choices = [];
    }
    a.english.blocks = [];
    delete a.english.translators; delete a.english.arbiter;
  });
  assert.equal(run(dir).status, 0);
  for (const field of ["translators", "arbiter"]) {
    editAudit(dir, a => { a.english[field] = field === "translators" ? [] : "r5"; });
    rejected(dir, 1, "english blocks", auditFile);
    editAudit(dir, a => { delete a.english[field]; });
  }
});

for (const extension of ["png", "jpg"]) {
  test(`local ${extension} scan fingerprints are checked`, t => {
    const dir = copy(t), scanPath = resolve(dir, "p001." + extension);
    writeFileSync(scanPath, "invented scan bytes");
    editJson(dir, folder + "/file.yaml", a => { a.pages[0].sha256 = hash(readFileSync(scanPath)); });
    const args = [document, "--scans", "."], result = run(dir, args);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `OK ${document}\n`);
    writeFileSync(scanPath, "changed scan bytes");
    rejected(dir, 1, "scan sha256", scanPath, args);
    unlinkSync(scanPath);
    rejected(dir, 2, "scan sha256", resolve(dir, "p001.png"), args);
  });
}

test("bad invocation exits 2", t => {
  const dir = copy(t);
  for (const args of [[], [document, "--scans"], [document, "--other", "."], ["../d001"]]) {
    rejected(dir, 2, "usage", "-", args);
  }
});

test("a document path containing a parent segment exits 2", t => {
  const dir = copy(t);
  rejected(dir, 2, "usage", "-", ["br/br-test/../br-test/INVENTED.0.0.1/d001"]);
});

function checkSums(dir: string) {
  const entries = readFileSync(resolve(dir, "SHA256SUMS"), "utf8").trimEnd().split("\n");
  const names: string[] = [];
  for (const entry of entries) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(entry);
    assert.ok(match, "valid SHA256SUMS entry");
    assert.equal(hash(readFileSync(resolve(dir, match[2]))), match[1], match[2]);
    names.push(match[2]);
  }
  return names;
}
test("fixture files match the complete SHA256SUMS manifest", t => {
  const dir = copy(t);
  const names = checkSums(dir);
  assert.deepEqual(names.sort(), readdirSync(resolve(dir, folder)).map(name => folder + "/" + name).sort());
});

test("layout-2 to layout-6, look-1 and look-2 byte copies match their pinned SHA256SUMS", () => {
  const dir = resolve(root, "scripts/rules");
  assert.deepEqual(checkSums(dir), ["layout-2.ts", "layout-3.ts", "layout-4.ts", "layout-5.ts", "layout-6.ts", "look-1.ts", "look-2.ts"]);
  assert.equal(hash(readFileSync(resolve(dir, "layout-2.ts"))), "6ad09a937185871354b7c7b5386fff75b5ff957f0dc73348c9730ef1b9ca9b26");
  assert.equal(hash(readFileSync(resolve(dir, "layout-3.ts"))), "062fee486964391e178eb6f2f1e98a3e708ce82730439d8ee465fb582ba62c97");
  assert.equal(hash(readFileSync(resolve(dir, "layout-4.ts"))), "a2a6a942b0fa19b24204d205737028922c70514beec341338be7f1eed3effd31");
  assert.equal(hash(readFileSync(resolve(dir, "layout-5.ts"))), "2647f76ebc18b55c5e4ae0909b128bbc38b3f439ff77ea31ba4289c60e050416");
  assert.equal(hash(readFileSync(resolve(dir, "layout-6.ts"))), "ab973e6b7b8a992303e97a204db1a1c21d75043faab16ba0fe4621db424d463b");
  assert.equal(hash(readFileSync(resolve(dir, "look-1.ts"))), "2f8bf8fa872a3d6f1ae36318ac00971ec9debdd94c6a8d37cc5e19497106a61e");
  assert.equal(hash(readFileSync(resolve(dir, "look-2.ts"))), "2570ea7b4caef31500b80d9bdd1ae5fb7889ee80125707dead599f0c23e28d74");
});

test("a page compared under layout-3 verifies with its byte copy", t => {
  const dir = copy(t);
  editAudit(dir, a => { for (const page of a.pages) page.rule = "layout-3"; });
  assert.equal(run(dir).status, 0);
});

test("a page compared under layout-4 verifies with its byte copy", t => {
  const dir = copy(t);
  editAudit(dir, a => { for (const page of a.pages) page.rule = "layout-4"; });
  assert.equal(run(dir).status, 0);
});

test("a page compared under layout-5 verifies with its byte copy", t => {
  const dir = copy(t);
  editAudit(dir, a => { for (const page of a.pages) page.rule = "layout-5"; });
  assert.equal(run(dir).status, 0);
});

test("a page compared under layout-6 verifies with its byte copy", t => {
  const dir = copy(t);
  editAudit(dir, a => { for (const page of a.pages) page.rule = "layout-6"; });
  assert.equal(run(dir).status, 0);
});

// Stamp runs use the existing run() helper, including its no-leak assertion.
import { mkdirSync } from "node:fs";

const stampFixtures = resolve(fixtures, "stamp");
const stampedManifest = "proofs/2026-12-05/manifest.txt";
const stampArgs = [document, "--stamp"];

function installStampClient(dir: string) {
  mkdirSync(resolve(dir, ".ots/bin"), { recursive: true });
  writeFileSync(resolve(dir, ".ots/bin/ots"), `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const args = process.argv.slice(2);
assert.equal(args.length, 3);
assert.deepEqual(args.slice(0, 2), ["--no-cache", "info"]);
assert.match(args[2], /^proofs\\/\\d{4}-\\d{2}-\\d{2}\\/manifest\\.txt\\.ots$/);
writeFileSync(".stamp-client-calls", JSON.stringify(args) + "\\n", { flag: "a" });
const digest = createHash("sha256").update(readFileSync(args[2])).digest("hex");
process.stdout.write(readFileSync(resolve("stamp/info", digest + ".txt")));
`, { mode: 0o755 });
}
function copyNight(dir: string, date: string) {
  mkdirSync(resolve(dir, "proofs"), { recursive: true });
  cpSync(resolve(stampFixtures, "proofs", date), resolve(dir, "proofs", date), { recursive: true });
}
function stampCopy(t: { after: (fn: () => void) => void }, date = "2026-12-05") {
  const dir = copy(t);
  copyNight(dir, date);
  installStampClient(dir);
  return dir;
}
function stampRejected(dir: string, code: number, check: string, item?: string) {
  const result = run(dir, stampArgs);
  assert.equal(result.status, code, result.stderr);
  assert.ok(result.stderr.startsWith(`FAIL ${check}: `), result.stderr);
  assert.equal(result.stderr.split("\n").length, 2, "one diagnostic line only");
  if (item) assert.ok(result.stderr.endsWith(` ${item}\n`), result.stderr);
  return result;
}

test("The verifier fails on a changed digest and reports pending with its own code", t => {
  const dir = stampCopy(t), result = run(dir, stampArgs);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `scan fingerprints not checked\nstamp ${stampedManifest} height 900001\n`
    + `.ots/bin/ots verify ${stampedManifest}.ots\nOK ${document}\n`);
  assert.equal(readFileSync(resolve(dir, ".stamp-client-calls"), "utf8"),
    JSON.stringify(["--no-cache", "info", stampedManifest + ".ots"]) + "\n");

  const changed = stampCopy(t), target = resolve(changed, stampedManifest);
  const manifest = readFileSync(target, "utf8");
  const line = manifest.split("\n").find(line => line.endsWith(` A ${document}.md`))!;
  assert.ok(line);
  const different = (line[0] === "0" ? "1" : "0") + line.slice(1);
  writeFileSync(target, manifest.replace(line, different));
  stampRejected(changed, 1, "stamp proof");

  const wrongProof = stampCopy(t);
  cpSync(resolve(stampFixtures, "proofs/2026-12-06/manifest.txt.ots"), resolve(wrongProof, stampedManifest + ".ots"));
  stampRejected(wrongProof, 1, "stamp proof");

  stampRejected(stampCopy(t, "2026-12-06"), 3, "stamp pending", "waiting-for-bitcoin");
});

test("Missing stamp proof files exit 2", t => {
  for (const path of [stampedManifest + ".ots", "proofs/2026-12-05/status.json"]) {
    const dir = stampCopy(t);
    unlinkSync(resolve(dir, path));
    stampRejected(dir, 2, "stamp proof");
  }
});

test("A file in no manifest waits for the nightly stamp with exit 3", t => {
  const dir = stampCopy(t);
  rmSync(resolve(dir, "proofs"), { recursive: true });
  const result = stampRejected(dir, 3, "stamp pending", "waiting-for-the-nightly-stamp");
  const paths = readdirSync(resolve(fixtures, folder)).map(name => `${folder}/${name}`);
  assert.ok(paths.some(path => result.stderr === `FAIL stamp pending: ${path} waiting-for-the-nightly-stamp\n`), result.stderr);
});

for (const path of [folder + "/file.yaml", document + ".raw-2.md"]) {
  test(`A confirmed manifest missing ${path.split("/").at(-1)} waits for the nightly stamp`, t => {
    const dir = stampCopy(t), target = resolve(dir, stampedManifest);
    const manifest = readFileSync(target, "utf8").split("\n")
      .filter(line => !line.endsWith(` A ${path}`)).join("\n");
    assert.equal(manifest.split("\n").filter(line => line.includes(" A ")).length, 6);
    const proof = Buffer.from(`confirmed partial coverage without ${path}\n`);
    const info = readFileSync(resolve(stampFixtures, "info", hash(readFileSync(target + ".ots")) + ".txt"), "utf8")
      .replace(/^File sha256 hash: [a-f0-9]{64}/m, `File sha256 hash: ${hash(manifest)}`);
    writeFileSync(target, manifest);
    writeFileSync(target + ".ots", proof);
    writeFileSync(resolve(dir, "stamp/info", hash(proof) + ".txt"), info);
    editJson(dir, "proofs/2026-12-05/status.json", status => { status.manifest_sha256 = hash(manifest); });
    const result = stampRejected(dir, 3, "stamp pending", "waiting-for-the-nightly-stamp");
    assert.equal(result.stderr, `FAIL stamp pending: ${path} waiting-for-the-nightly-stamp\n`);
  });
}

test("An unavailable stamp client exits 2", t => {
  const dir = stampCopy(t);
  rmSync(resolve(dir, ".ots"), { recursive: true });
  mkdirSync(resolve(dir, "empty-bin"));
  // Isolate PATH so a developer's installed ots cannot satisfy this case.
  const saved = process.env.PATH;
  try {
    process.env.PATH = resolve(dir, "empty-bin");
    stampRejected(dir, 2, "stamp client");
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
});

test("A status digest differing from its manifest exits 1", t => {
  const dir = stampCopy(t);
  editJson(dir, "proofs/2026-12-05/status.json", status => { status.manifest_sha256 = "0".repeat(64); });
  stampRejected(dir, 1, "stamp status");
});

test("A confirmed status with a different Bitcoin height is refused", t => {
  const dir = stampCopy(t);
  editJson(dir, "proofs/2026-12-05/status.json", status => { status.height = 900002; });
  const result = stampRejected(dir, 1, "stamp status");
  assert.equal(result.stderr, "FAIL stamp status: proofs/2026-12-05/status.json -\n");
});

test("A confirmed status without a Bitcoin attestation is refused", t => {
  const dir = stampCopy(t, "2026-12-06");
  const confirmed = JSON.parse(readFileSync(resolve(stampFixtures, "proofs/2026-12-05/status.json"), "utf8"));
  editJson(dir, "proofs/2026-12-06/status.json", status => {
    Object.assign(status, { state: "confirmed", height: confirmed.height, block_time: confirmed.block_time,
      block_time_source: confirmed.block_time_source, confirmed_at: confirmed.confirmed_at });
  });
  const result = stampRejected(dir, 1, "stamp status");
  assert.equal(result.stderr, "FAIL stamp status: proofs/2026-12-06/status.json -\n");
});

for (const height of [-1, 0]) {
  test(`A confirmed status with height ${height} is refused`, t => {
    const dir = stampCopy(t);
    editJson(dir, "proofs/2026-12-05/status.json", status => { status.height = height; });
    const result = stampRejected(dir, 1, "stamp status");
    assert.equal(result.stderr, "FAIL stamp status: proofs/2026-12-05/status.json -\n");
  });
}

test("A confirmed manifest is preferred to a newer pending manifest", t => {
  const dir = stampCopy(t);
  copyNight(dir, "2026-12-06");
  const result = run(dir, stampArgs);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `scan fingerprints not checked\nstamp ${stampedManifest} height 900001\n`
    + `.ots/bin/ots verify ${stampedManifest}.ots\nOK ${document}\n`);
});

test("Stamp failures prefer missing evidence then invalid proof then pending coverage", t => {
  for (const missing of [false, true]) {
    const dir = stampCopy(t), target = resolve(dir, stampedManifest);
    // The remaining five A lines still select this proof, whose digest is now
    // wrong; the removed line also creates an uncovered file (exit 3).
    writeFileSync(target, readFileSync(target, "utf8").split("\n")
      .filter(line => !line.endsWith(` A ${document}.raw-2.md`)).join("\n"));
    if (missing) unlinkSync(resolve(dir, stampedManifest + ".ots"));
    stampRejected(dir, missing ? 2 : 1, "stamp proof");
  }
});
