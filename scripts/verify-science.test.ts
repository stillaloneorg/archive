import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const fixtures = resolve(root, "test/fixtures/science");
const verifier = resolve(root, "scripts/verify-science.ts");
const text = "science/text-test/example", signal = "science/signal-test/example";
const answers = ["Invented private remark.", "Invented private judgement reason.", "Invented private decision reason.", "PRIVATE_ANSWER_SENTINEL"];
function copy(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(resolve(root, "test/.verify-science-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(fixtures, resolve(dir, "science"), { recursive: true });
  return dir;
}
function edit(dir: string, change: (value: any) => void, folder = text) {
  const path = resolve(dir, folder, "results.yaml"), value = JSON.parse(readFileSync(path, "utf8"));
  change(value);
  writeFileSync(path, JSON.stringify(value));
}
function batch(dir: string, change: (value: string) => string, folder = text) {
  const path = resolve(dir, folder, "batch.yaml");
  writeFileSync(path, change(readFileSync(path, "utf8")));
}
function row(value: any, name: string) { return value.items.find((entry: any) => entry.id.startsWith(name)); }
function frame(dir: string) { return signal + "/frames/" + readdirSync(resolve(dir, signal, "frames"))[0]; }
function run(dir: string, args = [text]) {
  const result = spawnSync(process.execPath, [verifier, ...args], { cwd: dir, encoding: "utf8" });
  assert.ifError(result.error);
  for (const answer of answers) assert.ok(!(result.stdout + result.stderr).includes(answer), "verifier leaked answer text");
  return result;
}
function rejected(dir: string, code: number, check: string, path = text + "/results.yaml", id = "-", args = [text]) {
  const result = run(dir, args);
  assert.equal(result.status, code, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `FAIL ${check}: ${path} ${id}\n`);
}

for (const [name, folder] of [["text", text], ["signal", signal]]) {
  test(`good ${name} batch verifies`, t => {
    const result = run(copy(t), [folder]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `OK ${folder}\n`);
  });
}

test("a changed frame byte fails its fingerprint", t => {
  const dir = copy(t), path = frame(dir), bytes = readFileSync(resolve(dir, path));
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(resolve(dir, path), bytes);
  rejected(dir, 1, "frame sha256", path, "-", [signal]);
});

test("a frame absent from the batch fails", t => {
  const dir = copy(t);
  const bytes = readFileSync(resolve(dir, frame(dir)));
  writeFileSync(resolve(dir, signal, "frames", "a".repeat(64) + ".png"), bytes);
  rejected(dir, 1, "frame sha256", signal + "/frames", "-", [signal]);
});

for (const name of ["missing", "extra", "duplicate"]) {
  test(`${name} result item fails the bijection`, t => {
    const dir = copy(t);
    edit(dir, value => {
      if (name === "missing") value.items.pop();
      if (name === "extra") value.items.push({ id: "PRIVATE_ANSWER_SENTINEL" });
      if (name === "duplicate") value.items[1] = value.items[0];
    });
    rejected(dir, 1, "items");
  });
}

const changes: [string, string, string, (entry: any) => void][] = [
  ["A and B share an owner", "agreed", "independence", e => { e.B.owner = e.A.owner; }],
  ["A and B share a family", "agreed", "independence", e => { e.B.family = e.A.family; }],
  ["C is missing for disagreement", "disagreement", "third", e => { delete e.C; }],
  ["C is missing for an audit", "audited", "third", e => { delete e.C; }],
  ["C is missing for none_fits", "lead", "third", e => { delete e.C; e.A.class = e.B.class = "none_fits"; }],
  ["C is present without need", "agreed", "third", e => { e.C = structuredClone(e.A); }],
  ["C shares A's owner", "disagreement", "third independence", e => { e.C.owner = e.A.owner; }],
  ["C shares B's owner", "disagreement", "third independence", e => { e.C.owner = e.B.owner; }],
  ["C shares A's model ignoring case", "disagreement", "third independence", e => { e.C.model = e.A.model.toUpperCase(); }],
  ["C shares B's model ignoring case", "disagreement", "third independence", e => { e.C.model = e.B.model.toUpperCase(); }],
  ["C is not top tier", "disagreement", "top tier", e => { e.C.model = "invented-small-model"; }],
  ["a lead without D fails fourth", "lead", "fourth", e => { delete e.D; }],
  ["D on an agreed item fails fourth", "agreed", "fourth", e => { e.D = structuredClone(e.A); }],
  ["D on an explained item fails fourth", "disagreement", "fourth", e => { e.D = structuredClone(e.C); }],
  ["D on an abstaining item fails fourth", "person", "fourth", e => { e.D = structuredClone(e.C); }],
  ["D without a matching first check fails fourth", "person", "fourth", e => { e.C.class = "none_fits"; e.D = structuredClone(e.C); }],
  ["D with C's family fails fourth independence", "lead", "fourth independence", e => { e.D.family = e.C.family; }],
  ["D with A's owner fails fourth independence", "lead", "fourth independence", e => { e.D.owner = e.A.owner; }],
  ["D with B's owner fails fourth independence", "lead", "fourth independence", e => { e.D.owner = e.B.owner; }],
  ["D with C's owner fails fourth independence", "lead", "fourth independence", e => { e.D.owner = e.C.owner; }],
  ["D with an unlisted model fails top tier", "lead", "top tier", e => { e.D.model = "invented-small-model"; }],
  ["D naming an explanation without a decision fails outcome", "lead", "outcome", e => { e.D.class = "bird"; e.outcome = "person"; }],
  ["D abstaining without a decision fails outcome", "lead", "outcome", e => { e.D.class = "cannot_tell"; e.outcome = "person"; }],
  ["a confirmed lead cannot have a decision", "lead", "outcome", e => { e.decision = {}; }],
  ["a person is A's owner under the shared numbering", "person", "person", e => { e.decision.person = e.A.owner.replace("owner-", "person-"); }],
  ["a person is B's owner under the shared numbering", "person", "person", e => { e.decision.person = e.B.owner.replace("owner-", "person-"); }],
  ["a person is C's owner under the shared numbering", "person", "person", e => { e.decision.person = e.C.owner.replace("owner-", "person-"); }],
  ["the recorded outcome is wrong", "disagreement", "outcome", e => { e.outcome = "person"; }],
  ["the audit flag is wrong", "audited", "audit", e => { e.audit = false; }],
  ["the final class is wrong", "agreed", "final", e => { e.final = "bird"; }],
  ["the lead flag is wrong", "lead", "final", e => { e.lead = false; }],
  ["a decision is missing", "person", "outcome", e => { delete e.decision; }],
  ["a decision is unexpected", "agreed", "outcome", e => { e.decision = {}; }],
  ["a person's final class is disallowed", "person", "decision", e => { e.decision.final = "cannot_tell"; }],
  ["a person's lead flag is wrong", "person", "decision", e => { e.decision.lead = true; }],
  ["a person's final disagrees with the result", "person", "final", e => { e.final = "bird"; }],
  ["A cannot abstain", "agreed", "structure", e => { e.A.class = "cannot_tell"; }],
];
for (const [name, prefix, check, change] of changes) {
  test(name, t => {
    const dir = copy(t);
    let id = "";
    edit(dir, value => { const entry = row(value, prefix); id = entry.id; change(entry); });
    rejected(dir, 1, check, text + "/results.yaml", id);
  });
}

test("a confirmed lead passes", t => {
  const dir = copy(t);
  for (const first of ["A", "B", "both"]) {
    edit(dir, value => {
      const entry = row(value, "lead");
      entry.A.class = first === "B" ? "cloud" : "none_fits";
      entry.B.class = first === "A" ? "cloud" : "none_fits";
    });
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `OK ${text}\n`);
  }
});

test("D with A's model and another family passes", t => {
  const dir = copy(t);
  edit(dir, value => {
    const entry = row(value, "lead");
    entry.D.model = entry.A.model.toUpperCase();
    entry.D.family = "invented-family";
  });
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
});

test("D accepts all listed top tier models ignoring case", t => {
  const dir = copy(t);
  for (const model of ["CLAUDE-FABLE-5-2", "CLAUDE-OPUS-5-5", "GPT-6.2-ASTRA"]) {
    edit(dir, value => { row(value, "lead").D.model = model; });
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
  }
});

for (const answer of ["cloud", "bird", "cannot_tell"]) {
  test(`D naming ${answer} with a decision passes`, t => {
    const dir = copy(t);
    edit(dir, value => {
      const entry = row(value, "lead");
      entry.D.class = answer; entry.outcome = "person";
      entry.decision = structuredClone(row(value, "person").decision);
      entry.final = entry.decision.final; entry.lead = entry.decision.lead;
    });
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
  });
}

for (const owner of ["A", "B", "C", "D"]) {
  test(`a decision after D cannot use ${owner}'s owner`, t => {
    const dir = copy(t);
    let id = "";
    edit(dir, value => {
      const entry = row(value, "lead"); id = entry.id;
      entry.D.class = "bird"; entry.outcome = "person";
      entry.decision = { ...structuredClone(row(value, "person").decision), person: entry[owner].owner.replace("owner-", "person-") };
      entry.final = entry.decision.final; entry.lead = entry.decision.lead;
    });
    rejected(dir, 1, "person", text + "/results.yaml", id);
  });
}

for (const field of ["owner", "family", "model", "effort", "class", "reason", "evidence"]) {
  test(`D needs ${field} in its structure`, t => {
    const dir = copy(t);
    let id = "";
    edit(dir, value => { const entry = row(value, "lead"); id = entry.id; delete entry.D[field]; });
    rejected(dir, 1, "structure", text + "/results.yaml", id);
  });
}

test("D cannot name an unlisted class", t => {
  const dir = copy(t);
  let id = "";
  edit(dir, value => { const entry = row(value, "lead"); id = entry.id; entry.D.class = "PRIVATE_ANSWER_SENTINEL"; });
  rejected(dir, 1, "structure", text + "/results.yaml", id);
});

test("signal items cannot carry an audit flag", t => {
  const dir = copy(t);
  edit(dir, value => { value.items[0].audit = true; }, signal);
  rejected(dir, 1, "audit", signal + "/results.yaml", "candidate", [signal]);
});

test("all listed top tier models are accepted ignoring case", t => {
  const dir = copy(t);
  for (const model of ["CLAUDE-FABLE-5-2", "CLAUDE-OPUS-5-5", "GPT-6.2-ASTRA"]) {
    edit(dir, value => {
      const entry = row(value, "disagreement");
      entry.A.model = "invented-first"; entry.B.model = "invented-second"; entry.C.model = model;
    });
    assert.equal(run(dir).status, 0, model);
  }
});

test("a person may record any allowed class a lead or more evidence", t => {
  const dir = copy(t);
  for (const final of ["cloud", "bird", "none_fits", "more_evidence"]) {
    edit(dir, value => {
      const entry = row(value, "person");
      entry.final = entry.decision.final = final;
      entry.lead = entry.decision.lead = final === "none_fits";
    });
    assert.equal(run(dir).status, 0, final);
  }
});

test("C disagreeing with both first checks needs a person", t => {
  const dir = copy(t);
  edit(dir, value => { row(value, "person").C.class = "none_fits"; });
  assert.equal(run(dir).status, 0);
});

test("an audit disagreement needs a person", t => {
  const dir = copy(t);
  edit(dir, value => {
    const entry = row(value, "audited");
    entry.C.class = "bird"; entry.outcome = "person";
    entry.decision = structuredClone(row(value, "person").decision);
  });
  assert.equal(run(dir).status, 0);
});

test("unsupported YAML fails closed including an anchor", t => {
  const dir = copy(t), original = readFileSync(resolve(dir, text, "batch.yaml"), "utf8");
  for (const replacement of ["&anchor invented-1", "*alias", "!tag invented-1", "|", ">", "[not JSON]"]) {
    writeFileSync(resolve(dir, text, "batch.yaml"), original.replace("'invented-1'", replacement));
    rejected(dir, 1, "structure", text + "/batch.yaml");
  }
  for (const extra of ["\n---\nquestion: PRIVATE_ANSWER_SENTINEL\n", "\nbatch: example\n", "\n  unexpected: value\n"]) {
    writeFileSync(resolve(dir, text, "batch.yaml"), original + extra);
    rejected(dir, 1, "structure", text + "/batch.yaml");
  }
});

test("malformed results never print answer text", t => {
  const dir = copy(t);
  writeFileSync(resolve(dir, text, "results.yaml"), '{"PRIVATE_ANSWER_SENTINEL');
  rejected(dir, 1, "structure");
});

test("missing batch results or frame exits 2", t => {
  for (const name of ["batch.yaml", "results.yaml", "frame"]) {
    const dir = copy(t), path = name === "frame" ? frame(dir) : signal + "/" + name;
    unlinkSync(resolve(dir, path));
    rejected(dir, 2, name === "frame" ? "frame sha256" : "structure",
      name === "frame" ? path.replace(/\.png$/, "") : path, "-", [signal]);
  }
});

test("bad invocation exits 2", t => {
  const dir = copy(t);
  for (const args of [[], [text, "extra"], ["../example"], ["science/text-test/.."], ["science/../example"], ["/science/text-test/example"]]) {
    rejected(dir, 2, "usage", "-", "-", args);
  }
});
