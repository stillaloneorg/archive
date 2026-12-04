import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const repository = "stillaloneorg/archive-staging";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const bytes = (cwd: string, path: string) => readFileSync(resolve(cwd, path));

function repo(t: TestContext) {
  const cwd = mkdtempSync(resolve(root, "test/.manifest-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: resolve(cwd, ".git/no-global-config"),
    GIT_AUTHOR_NAME: "Archive Fixture", GIT_AUTHOR_EMAIL: "fixture@stillalone.invalid",
    GIT_AUTHOR_DATE: "2026-12-01T00:00:00+0000",
    GIT_COMMITTER_NAME: "Archive Fixture", GIT_COMMITTER_EMAIL: "fixture@stillalone.invalid",
    GIT_COMMITTER_DATE: "2026-12-01T00:00:00+0000",
  });
  function git(...args: string[]) {
    const result = spawnSync("git", ["-C", cwd, "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
      { env, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function put(path: string, value: string) {
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    writeFileSync(resolve(cwd, path), value);
  }
  function commit(message: string) {
    git("add", "--all");
    git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  }
  git("init", "-b", "main");
  return { cwd, env, git, put, commit };
}

function previous(date: string, head: string) {
  return `stillalone-manifest 1\nrepository ${repository}\ndate ${date}\nbase none\nhead ${head}\n`;
}

test("The manifest bytes match the fixture", async t => {
  const { runManifest } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "a at base\n"); r.put("b.md", "b at base\n");
  const base = r.commit("base");
  rmSync(resolve(r.cwd, "a.md"));
  r.put("b.md", "b at head\n"); r.put("c/ação.md", "c at head\n");
  r.put("proofs/2026-12-03/manifest.txt", previous("2026-12-03", base));
  const head = r.commit("head");
  // These identifiers and the oracle were calculated with Git and SHA-256 alone.
  assert.equal(base, "3170d60f71adbb937a9d52c025d10cd89bda3d85");
  assert.equal(head, "66824f94a3c3b3ec02b312bea5033c2129936ae1");
  assert.deepEqual(runManifest({ cwd: r.cwd, repository, date: "2026-12-04", head }),
    { status: "written", path: "proofs/2026-12-04/manifest.txt" });
  assert.deepEqual(bytes(r.cwd, "proofs/2026-12-04/manifest.txt"),
    bytes(root, "test/fixtures/stamp/manifest-2026-12-04.txt"));
});

test("A day without change writes no stamp and proof-only commits cannot start another", async t => {
  const { manifestBytes, runManifest } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "first\n"); const base = r.commit("base");
  r.put("proofs/2026-12-03/manifest.txt", previous("2026-12-03", base));
  function unchanged(head: string) {
    assert.equal(manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base, head }), null);
    assert.deepEqual(runManifest({ cwd: r.cwd, repository, date: "2026-12-04", head }),
      { status: "no change", path: "proofs/2026-12-04/manifest.txt" });
    assert.equal(existsSync(resolve(r.cwd, "proofs/2026-12-04")), false);
  }
  unchanged(base);
  unchanged(r.commit("manifest"));
  r.put("proofs/2026-12-03/manifest.txt.ots", "upgraded proof\n");
  unchanged(r.commit("proof only"));
});

test("A missed night is covered by the next and a date is stamped once", async t => {
  const { runManifest } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "first\n"); const h1 = r.commit("H1");
  r.put("proofs/2026-12-03/manifest.txt", previous("2026-12-03", h1));
  r.put("b.md", "second\n"); r.commit("H2");
  r.put("c.md", "third\n"); const head = r.commit("H3");
  assert.equal(existsSync(resolve(r.cwd, "proofs/2026-12-04")), false);
  const options = { cwd: r.cwd, repository, date: "2026-12-05", head };
  assert.equal(runManifest(options).status, "written");
  const path = "proofs/2026-12-05/manifest.txt", before = bytes(r.cwd, path);
  assert.equal(before.toString(), `stillalone-manifest 1\nrepository ${repository}\ndate 2026-12-05\n`
    + `base ${h1}\nhead ${head}\n${hash("second\n")} A b.md\n${hash("third\n")} A c.md\n`);
  r.put("d.md", "fourth\n"); const later = r.commit("H4");
  assert.deepEqual(runManifest({ ...options, head: later }), { status: "exists", path });
  assert.deepEqual(bytes(r.cwd, path), before);
});

test("A base outside the head's ancestry is refused", async t => {
  const { manifestBytes } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "base\n"); const base = r.commit("base");
  r.put("a.md", "future\n"); const future = r.commit("future");
  assert.throws(() => manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: future, head: base }),
    { message: "base is not an ancestor" });
});

test("A path with a control character is refused", async t => {
  const { manifestBytes } = await import("./manifest.ts");
  const r = repo(t);
  r.put("tab\tname.md", "bytes\n"); const head = r.commit("tab path");
  assert.throws(() => manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: null, head }),
    { message: "path has a control character" });
});

for (const separator of ["\u2028", "\u2029"]) {
  test(`A path with U+${separator.codePointAt(0)!.toString(16).toUpperCase()} is refused`, async t => {
    const { manifestBytes } = await import("./manifest.ts");
    const r = repo(t);
    r.put(`bad${separator}name.md`, "bytes\n"); const head = r.commit("separator path");
    assert.throws(() => manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: null, head }),
      { message: "path has a line separator" });
  });
}

test("A path with an invalid UTF-8 byte is refused", async t => {
  const { manifestBytes } = await import("./manifest.ts");
  const r = repo(t), blob = r.git("hash-object", "-w", "--stdin");
  const tree = spawnSync("git", ["-C", r.cwd, "mktree", "-z"], { env: r.env, encoding: "utf8",
    input: Buffer.concat([Buffer.from(`100644 blob ${blob}\tbad`), Buffer.from([0xff]), Buffer.from("name.md\0")]) });
  assert.ifError(tree.error);
  assert.equal(tree.status, 0, tree.stderr);
  const head = r.git("commit-tree", tree.stdout.trim(), "-m", "invalid UTF-8 path");
  assert.throws(() => manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: null, head }),
    { message: "path is not valid UTF-8" });
});

test("The first manifest lists every head path with base none", async t => {
  const { manifestBytes, lastHead } = await import("./manifest.ts");
  const r = repo(t);
  // U+10000 sorts before U+E000 as UTF-16, and after it as UTF-8 bytes.
  const paths = ["z.md", "é.md", "\u{10000}.md", "\ue000.md"];
  for (const path of paths) r.put(path, path + "\n");
  r.put("proofs/ignored", "excluded\n"); r.put("proofs-note.md", "included\n");
  const head = r.commit("first");
  assert.equal(lastHead(r.cwd), null);
  const expected = ["proofs-note.md", "z.md", "é.md", "\ue000.md", "\u{10000}.md"];
  assert.equal(manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: null, head })!.toString(),
    `stillalone-manifest 1\nrepository ${repository}\ndate 2026-12-04\nbase none\nhead ${head}\n`
    + expected.map(path => `${hash(path === "proofs-note.md" ? "included\n" : path + "\n")} A ${path}\n`).join(""));
});

test("The CLI prints written, no change and exists and reports refusals", async t => {
  await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "base\n"); const head = r.commit("base");
  function cli(args: string[]) {
    const result = spawnSync(process.execPath, [resolve(root, "scripts/manifest.ts"), ...args],
      { cwd: r.cwd, env: r.env, encoding: "utf8" });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }
  assert.deepEqual(cli([repository, "2026-12-03", head]),
    { status: 0, stdout: "written proofs/2026-12-03/manifest.txt\n", stderr: "" });
  assert.deepEqual(cli([repository, "2026-12-04", head]), { status: 0, stdout: "no change\n", stderr: "" });
  assert.deepEqual(cli([repository, "2026-12-03", head]),
    { status: 0, stdout: "exists proofs/2026-12-03/manifest.txt\n", stderr: "" });
  for (const args of [[], [repository, "not-a-date", head], [repository, "2026-12-04", "not-a-head"]]) {
    assert.deepEqual(cli(args), { status: 2, stdout: "", stderr: "FAIL manifest: bad arguments\n" });
  }
  r.put("bad\tpath.md", "bad\n"); const bad = r.commit("bad path");
  assert.deepEqual(cli([repository, "2026-12-04", bad]),
    { status: 1, stdout: "", stderr: "FAIL manifest: path has a control character\n" });
});

test("Manifest hashes come from Git objects rather than checked-out bytes", async t => {
  const { manifestBytes } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "old\n"); const base = r.commit("base");
  r.put("a.md", "new\n"); const head = r.commit("head");
  r.put("a.md", "uncommitted\n"); r.put("untracked.md", "untracked\n");
  assert.equal(manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base, head })!.toString(),
    `stillalone-manifest 1\nrepository ${repository}\ndate 2026-12-04\nbase ${base}\nhead ${head}\n`
    + `${hash("new\n")} A a.md\n`);
});

test("Non-regular paths are refused on the side being hashed", async t => {
  const { manifestBytes } = await import("./manifest.ts");
  for (const deleted of [false, true]) {
    const r = repo(t);
    r.put("a.md", "regular\n");
    symlinkSync("a.md", resolve(r.cwd, "link.md"));
    const base = r.commit("link");
    let head = base;
    if (deleted) { rmSync(resolve(r.cwd, "link.md")); head = r.commit("delete link"); }
    assert.throws(() => manifestBytes({ cwd: r.cwd, repository, date: "2026-12-04", base: deleted ? base : null, head }),
      { message: "path is not a regular file" });
  }
});

test("lastHead uses the newest date folder in the working tree", async t => {
  const { lastHead } = await import("./manifest.ts");
  const r = repo(t), older = "1".repeat(40), newer = "2".repeat(40);
  r.put("proofs/2026-12-03/manifest.txt", previous("2026-12-03", older));
  r.commit("old manifest");
  r.put("proofs/2026-12-05/manifest.txt", previous("2026-12-05", newer));
  r.put("proofs/zzzz/manifest.txt", previous("zzzz", "3".repeat(40)));
  r.put("proofs/2026-12-06-extra/manifest.txt", previous("extra", "4".repeat(40)));
  assert.equal(lastHead(r.cwd), newer);
});

test("An existing manifest in the head tree is never rewritten", async t => {
  const { runManifest } = await import("./manifest.ts");
  const r = repo(t);
  r.put("a.md", "first\n"); const base = r.commit("base");
  const path = "proofs/2026-12-04/manifest.txt";
  r.put(path, previous("2026-12-04", base)); const head = r.commit("manifest");
  rmSync(resolve(r.cwd, path));
  assert.deepEqual(runManifest({ cwd: r.cwd, repository, date: "2026-12-04", head }), { status: "exists", path });
  assert.equal(existsSync(resolve(r.cwd, path)), false);
});
