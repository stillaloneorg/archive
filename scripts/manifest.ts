import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Options = { cwd: string; repository: string; date: string; head: string; base: string | null };
type Entry = { path: Buffer; mode: string; oid: string };
const maxBuffer = 256 * 1024 * 1024;
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const refusals = new Set(["bad arguments", "path is not a regular file", "path has a control character", "path is not valid UTF-8", "path has a line separator", "base is not an ancestor"]);

function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    && new Date(date + "T00:00:00Z").toISOString().slice(0, 10) === date;
}
function validate({ repository, date, base, head }: Options) {
  let dateOK = false;
  try { dateOK = validDate(date); } catch { /* Invalid calendar date. */ }
  if (!["stillaloneorg/archive", "stillaloneorg/archive-staging"].includes(repository)
    || !dateOK || !commitId.test(head) || (base !== null && !commitId.test(base))) throw new Error("bad arguments");
}
function git(cwd: string, args: string[]) {
  const result = spawnSync("git", ["-C", cwd, ...args], { maxBuffer });
  if (result.error || result.status !== 0) throw new Error("git failed");
  return result.stdout;
}
function nulFields(bytes: Buffer): Buffer[] {
  const fields: Buffer[] = [];
  let start = 0;
  for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, start)) {
    fields.push(bytes.subarray(start, end));
    start = end + 1;
  }
  return fields;
}
function tree(cwd: string, commit: string) {
  const entries = new Map<string, Entry>();
  for (const record of nulFields(git(cwd, ["ls-tree", "-r", "-z", "--full-tree", commit]))) {
    const tab = record.indexOf(9);
    const [mode, , oid] = record.subarray(0, tab).toString("ascii").split(" ");
    const path = record.subarray(tab + 1);
    entries.set(path.toString("hex"), { path, mode, oid });
  }
  return entries;
}

export function manifestBytes(options: Options): Buffer | null {
  validate(options);
  const { cwd, repository, date, base, head } = options;
  if (base !== null) {
    const ancestor = spawnSync("git", ["-C", cwd, "merge-base", "--is-ancestor", base, head], { maxBuffer });
    if (ancestor.status === 1) throw new Error("base is not an ancestor");
    if (ancestor.error || ancestor.status !== 0) throw new Error("git failed");
  }
  const after = tree(cwd, head), before = base === null ? new Map<string, Entry>() : tree(cwd, base);
  const changes: { path: Buffer; kind: "A" | "D" }[] = [];
  if (base === null) {
    for (const entry of after.values()) changes.push({ path: entry.path, kind: "A" });
  } else {
    const fields = nulFields(git(cwd, ["diff", "-z", "--name-status", "--no-renames", base, head]));
    for (let i = 0; i < fields.length; i += 2) {
      changes.push({ path: fields[i + 1], kind: fields[i].toString("ascii") === "D" ? "D" : "A" });
    }
  }
  const included = changes.filter(({ path }) => !path.subarray(0, 7).equals(Buffer.from("proofs/")))
    .sort((a, b) => Buffer.compare(a.path, b.path));
  if (!included.length) return null;
  const lines = [Buffer.from(`stillalone-manifest 1\nrepository ${repository}\ndate ${date}\nbase ${base ?? "none"}\nhead ${head}\n`)];
  for (const { path, kind } of included) {
    if (path.some(byte => byte < 0x20 || byte === 0x7f)) throw new Error("path has a control character");
    if (!isUtf8(path)) throw new Error("path is not valid UTF-8");
    if (/[\u2028\u2029]/.test(path.toString("utf8"))) throw new Error("path has a line separator");
    const entry = (kind === "D" ? before : after).get(path.toString("hex"));
    if (!entry || !["100644", "100755"].includes(entry.mode)) throw new Error("path is not a regular file");
    const digest = createHash("sha256").update(git(cwd, ["cat-file", "blob", entry.oid])).digest("hex");
    lines.push(Buffer.from(`${digest} ${kind} `), path, Buffer.from("\n"));
  }
  return Buffer.concat(lines);
}

export function lastHead(cwd: string): string | null {
  const proofs = resolve(cwd, "proofs");
  if (!existsSync(proofs)) return null;
  const dates = readdirSync(proofs, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  for (const date of dates) {
    const path = resolve(proofs, date, "manifest.txt");
    if (existsSync(path)) return /^head ([a-f0-9]+)$/m.exec(readFileSync(path, "utf8"))?.[1] ?? null;
  }
  return null;
}

export function runManifest(options: Omit<Options, "base">): { status: "exists" | "no change" | "written"; path: string } {
  validate({ ...options, base: null });
  const path = `proofs/${options.date}/manifest.txt`, target = resolve(options.cwd, path);
  if (existsSync(target) || tree(options.cwd, options.head).has(Buffer.from(path).toString("hex"))) return { status: "exists", path };
  const bytes = manifestBytes({ ...options, base: lastHead(options.cwd) });
  if (bytes === null) return { status: "no change", path };
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes, { flag: "wx" });
  return { status: "written", path };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3) throw new Error("bad arguments");
    const [repository, date, head] = args;
    const result = runManifest({ cwd: process.cwd(), repository, date, head });
    process.stdout.write(result.status === "no change" ? "no change\n" : `${result.status} ${result.path}\n`);
  } catch (error) {
    const message = error instanceof Error && refusals.has(error.message) ? error.message : "git failed";
    process.stderr.write(`FAIL manifest: ${message}\n`);
    process.exitCode = message === "bad arguments" ? 2 : 1;
  }
}
