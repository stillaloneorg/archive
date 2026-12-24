// Judges a pull request's head commit as data. Run it from a checkout of the base: node scripts/judge.ts <head commit>
// Nothing from the head is run, imported or used as configuration; only this checkout's verifiers read its files.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
// Paths are a stranger's text: keep control characters and runner commands ("##[") out of the log.
const show = (text: string) => text.replace(/[^\x20-\x7e]|##(?=\[)/g, "?");
class Refusal extends Error {}
function refuse(reason: string): never { throw new Refusal(reason); }
function run(command: string, ...args: string[]): Buffer {
  const result = spawnSync(command, args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  if (result.error || result.status !== 0) refuse(`${command} ${args[0]} failed`);
  return result.stdout;
}
const fields = (bytes: Buffer) => bytes.toString("utf8").split("\0").filter(Boolean);

// The files a verifier reads. Anything else a pull request changes is left to a person.
const documentFile = /^[a-z]{2}\/[^/]+\/[^/]+\/(?:file\.yaml|d\d{3,}\.[^/]+)$/;
const batchFile = /^science\/[^/]+\/[^/]+\/(?:batch\.yaml|results\.yaml|frames\/[^/]+)$/;

function judge(head: string, work: string): boolean {
  // With several merge bases, a diff against one of them can hide a change that the merge would make.
  const bases = run("git", "merge-base", "--all", "HEAD", head).toString().trim().split("\n");
  if (bases.length !== 1) refuse("the pull request has more than one merge base with main");

  const entries = fields(run("git", "ls-tree", "-r", "-z", "--full-tree", head)).map(line => {
    const [, mode, id, path] = /^(\d+) \w+ ([0-9a-f]+)\t([^]*)$/.exec(line) ?? refuse("an unreadable tree entry");
    return { mode, id, path };
  });
  for (const { mode, path } of entries) {
    if (mode !== "100644" && mode !== "100755") refuse(`not a regular file (mode ${mode}): ${show(path)}`);
    if (/[\x00-\x1f\x7f\ufffd\\]/.test(path) || path.split("/").some(part => ["", ".", ".."].includes(part) || /^\.git$/i.test(part))) {
      refuse(`unsafe path: ${show(path)}`);
    }
  }

  const changes = fields(run("git", "diff-tree", "-r", "-z", "--no-renames", "--name-status", bases[0], head));
  const changed: string[] = [];
  for (let i = 0; i < changes.length; i += 2) {
    const path = changes[i + 1];
    if (changes[i] === "D" && (documentFile.test(path) || /^(?:science|proofs)\//.test(path))) {
      refuse(`deletes a published file: ${show(path)}`);
    }
    changed.push(path);
  }

  const tar = join(work, "head.tar"), folder = join(work, "head");
  mkdirSync(folder);
  run("git", "archive", "--format=tar", `--output=${tar}`, head);
  run("tar", "-xf", tar, "-C", folder);
  // The head's own .gitattributes can make git archive leave files out or rewrite them.
  for (const { id, path } of entries) {
    let bytes: Buffer;
    try { bytes = readFileSync(join(folder, path)); } catch { refuse(`not extracted as committed: ${show(path)}`); }
    if (createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== id) {
      refuse(`not extracted as committed: ${show(path)}`);
    }
  }

  const documents = new Set<string>(), batches = new Set<string>(), unread = new Set<string>();
  for (const path of changed) {
    const parent = dirname(path), name = basename(path);
    const document = /^(d\d{3,})\./.exec(name), batch = /^(science\/[^/]+\/[^/]+)\//.exec(path);
    if (document) documents.add(parent + "/" + document[1]);
    let audits = 0;
    if (name === "file.yaml" && entries.some(entry => entry.path === path)) {
      for (const entry of readdirSync(join(folder, parent))) {
        const audit = /^(d\d{3,})\.audit\.json$/.exec(entry);
        if (audit) { documents.add(parent + "/" + audit[1]); audits++; }
      }
    }
    if (batch) batches.add(batch[1]);
    if (!batchFile.test(path) && !(documentFile.test(path) && (document || audits))) unread.add(path);
  }

  let passed = true;
  for (const [script, items] of [["verify.ts", documents], ["verify-science.ts", batches]] as const) {
    for (const item of [...items].sort()) {
      // An empty environment: no NODE_OPTIONS, and no PATH on which to find a program.
      const result = spawnSync(process.execPath, [join(import.meta.dirname, script), item], { cwd: folder, env: {}, encoding: "utf8" });
      for (const line of (result.stdout + result.stderr).split("\n").filter(Boolean)) console.log(show(line));
      if (result.error || result.status !== 0) { passed = false; console.log(`FAILED ${show(item)}`); }
    }
  }
  console.log(`${documents.size} documents and ${batches.size} science batches judged`);
  for (const path of [...unread].sort()) console.log(`NOT JUDGED ${show(path)}`);
  if (unread.size) {
    console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}${unread.size} changed files were not judged: a person must read them before merging`);
  }
  return passed;
}

const head = process.argv[2] ?? "";
if (process.argv.length !== 3 || !/^[0-9a-f]{40}$/.test(head)) {
  console.error("usage: node scripts/judge.ts <head commit, 40 hexadecimal digits>");
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), "judge-"));
try { process.exitCode = judge(head, work) ? 0 : 1; }
catch (error) {
  console.log(`REFUSED ${error instanceof Refusal ? error.message : "the judge could not finish"}`);
  process.exitCode = 1;
} finally { rmSync(work, { recursive: true, force: true }); }
