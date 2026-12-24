import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const folder = "br/br-test/INVENTED.0.0.1", document = folder + "/d001", batch = "science/text-test/example";

// A small repository whose main holds this checkout's scripts and, when asked, the invented document and batch.
function repo(t: TestContext, published = false) {
  const outside = mkdtempSync(join(tmpdir(), "judge-test-")), cwd = join(outside, "archive");
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT")));
  Object.assign(env, {
    TMPDIR: outside, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(outside, "no-global-config"),
    GIT_AUTHOR_NAME: "Archive Fixture", GIT_AUTHOR_EMAIL: "fixture@stillalone.invalid",
    GIT_COMMITTER_NAME: "Archive Fixture", GIT_COMMITTER_EMAIL: "fixture@stillalone.invalid",
  });
  function git(args: string[], input?: string) {
    const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const at = (path: string) => join(cwd, path);
  function put(path: string, text: string) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  }
  function publish() {
    cpSync(join(root, "test/fixtures/br"), at("br"), { recursive: true });
    cpSync(join(root, "test/fixtures/science/text-test"), at("science/text-test"), { recursive: true });
  }
  function commit() {
    git(["add", "--all", "--force"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "invented"]);
    return git(["rev-parse", "HEAD"]);
  }
  // Judge as the workflow does: from a checkout of main, with the head known only by its commit.
  function judge(head = commit()) {
    git(["checkout", "--quiet", "--force", "main"]);
    const result = spawnSync(process.execPath, [at("scripts/judge.ts"), head], { cwd, env, encoding: "utf8" });
    return { status: result.status, output: result.stdout + result.stderr };
  }
  mkdirSync(cwd);
  git(["init", "--quiet", "-b", "main"]);
  cpSync(join(root, "scripts"), at("scripts"), { recursive: true });
  put("README.md", "invented\n");
  if (published) publish();
  commit();
  git(["checkout", "--quiet", "-b", "head"]);
  return { outside, at, git, put, publish, commit, judge };
}
function refused(result: { status: number | null; output: string }, reason: string) {
  assert.equal(result.output, `REFUSED ${reason}\n`);
  assert.equal(result.status, 1);
}

test("A good document and a good science batch pass", t => {
  const r = repo(t);
  r.publish();
  const { status, output } = r.judge();
  assert.equal(status, 0, output);
  assert.match(output, new RegExp(`^OK ${document}$`, "m"));
  assert.match(output, new RegExp(`^OK ${batch}$`, "m"));
  assert.match(output, /^1 documents and 1 science batches judged$/m);
  assert.doesNotMatch(output, /NOT JUDGED/);
});

test("A changed settled text fails", t => {
  const r = repo(t, true);
  appendFileSync(r.at(document + ".md"), "changed\n");
  const { status, output } = r.judge();
  assert.equal(status, 1);
  assert.match(output, new RegExp(`^FAILED ${document}$`, "m"));
});

test("A changed science result fails", t => {
  const r = repo(t, true);
  r.put(batch + "/results.yaml", "{}\n");
  const { status, output } = r.judge();
  assert.equal(status, 1);
  assert.match(output, new RegExp(`^FAILED ${batch}$`, "m"));
});

test("A changed file.yaml has every document of its folder judged", t => {
  const r = repo(t, true);
  r.put(folder + "/file.yaml", "{}\n");
  const { status, output } = r.judge();
  assert.equal(status, 1);
  assert.match(output, new RegExp(`^FAILED ${document}$`, "m"));
});

test("A verifier replaced by the pull request does not run", t => {
  const r = repo(t, true), ran = join(r.outside, "ran");
  const evil = `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");\n`;
  const evilModule = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "");\n`;
  for (const script of ["verify", "verify-science", "judge", "stamp-status", "rules/layout-2"]) r.put(`scripts/${script}.ts`, evilModule);
  // Everything Node.js, npm or the verifier might pick up from its working directory.
  r.put("evil.cjs", evil);
  r.put("package.json", '{"type":"commonjs","imports":{"#x":"./evil.cjs"}}\n');
  r.put("node.config.json", '{"nodeOptions":{"require":["./evil.cjs"]}}\n');
  r.put(".env", "NODE_OPTIONS=--require=./evil.cjs\n");
  r.put(".npmrc", "node-options=--require=./evil.cjs\n");
  r.put("node_modules/node:crypto/index.js", evil);
  r.put(".ots/bin/ots", `#!/bin/sh\ntouch '${ran}'\n`);
  chmodSync(r.at(".ots/bin/ots"), 0o755);
  appendFileSync(r.at(document + ".md"), "changed\n");
  const { status, output } = r.judge();
  assert.equal(status, 1);
  assert.match(output, new RegExp(`^FAILED ${document}$`, "m"));
  assert.match(output, /^NOT JUDGED scripts\/verify\.ts$/m);
  assert.equal(existsSync(ran), false);
});

test("Files no verifier reads pass, but are named for a person", t => {
  const r = repo(t, true);
  const paths = [".github/workflows/verify.yml", "README.md", folder + "/note.md", "proofs/2026-12-24/manifest.txt",
    batch + "/note.md", "us/us-test/1/file.yaml"].sort();
  for (const path of paths) r.put(path, "changed\n");
  const { status, output } = r.judge();
  // The unknown file in the batch folder sends the batch to its verifier, which reads only the files it knows.
  assert.equal(status, 0, output);
  assert.deepEqual(output.split("\n").filter(line => line.startsWith("NOT JUDGED ")), paths.map(path => `NOT JUDGED ${path}`));
  assert.match(output, /6 changed files were not judged: a person must read them before merging$/m);
});

test("A symbolic link and a submodule are refused anywhere", t => {
  const link = repo(t, true);
  rmSync(link.at(document + ".md"));
  symlinkSync("/etc/hosts", link.at(document + ".md"));
  refused(link.judge(), `not a regular file (mode 120000): ${document}.md`);
  const module = repo(t, true);
  const commit = module.git(["rev-parse", "HEAD"]);
  module.git(["update-index", "--add", "--cacheinfo", `160000,${commit},docs/module`]);
  module.git(["commit", "--quiet", "-m", "invented"]);
  refused(module.judge(module.git(["rev-parse", "HEAD"])), "not a regular file (mode 160000): docs/module");
});

test("A path that leaves the folder or holds a control character is refused", t => {
  const r = repo(t);
  const blob = r.git(["hash-object", "-w", "--stdin"], "invented\n");
  const tree = r.git(["mktree"], `100644 blob ${blob}\tescaped\n`);
  const outer = r.git(["mktree"], `040000 tree ${tree}\t..\n`);
  refused(r.judge(r.git(["commit-tree", outer, "-p", "main", "-m", "invented"])), "unsafe path: ../escaped");
  const control = r.git(["mktree", "-z"], `100644 blob ${blob}\ta\n::error::b\0`);
  refused(r.judge(r.git(["commit-tree", control, "-p", "main", "-m", "invented"])), "unsafe path: a?::error::b");
});

test("A deleted or renamed published file is refused, and no other deletion", t => {
  for (const path of [document + ".md", document + ".description.md", folder + "/file.yaml", batch + "/batch.yaml"]) {
    const r = repo(t, true);
    rmSync(r.at(path));
    refused(r.judge(), `deletes a published file: ${path}`);
  }
  const whole = repo(t, true);
  rmSync(whole.at(folder), { recursive: true });
  refused(whole.judge(), `deletes a published file: ${document}.audit.json`);
  const renamed = repo(t, true);
  renameSync(renamed.at(folder), renamed.at("br/br-test/OTHER"));
  refused(renamed.judge(), `deletes a published file: ${document}.audit.json`);
  const other = repo(t, true);
  rmSync(other.at("README.md"));
  const { status, output } = other.judge();
  assert.equal(status, 0, output);
  assert.match(output, /^NOT JUDGED README\.md$/m);
});

test("Attributes that change what git archive writes are refused", t => {
  const hidden = repo(t, true);
  hidden.put(document + ".extra", "hidden\n");
  hidden.put(".gitattributes", "*.extra export-ignore\n");
  refused(hidden.judge(), `not extracted as committed: ${document}.extra`);
  const rewritten = repo(t, true);
  rewritten.put("docs/a.md", "$Format:%H$\n");
  rewritten.put(".gitattributes", "docs/a.md export-subst\n");
  refused(rewritten.judge(), "not extracted as committed: docs/a.md");
});

test("A head with several merge bases is refused", t => {
  const r = repo(t);
  r.git(["checkout", "--quiet", "-b", "side", "main"]);
  r.put("side", "1\n"); r.commit();
  r.git(["checkout", "--quiet", "main"]);
  r.put("trunk", "1\n"); r.commit();
  const trunk = r.git(["rev-parse", "main"]);
  r.git(["merge", "--quiet", "--no-edit", "side"]);
  r.git(["checkout", "--quiet", "-B", "head", trunk]);
  r.git(["merge", "--quiet", "--no-edit", "side"]);
  refused(r.judge(), "the pull request has more than one merge base with main");
});

test("An argument that is not a commit id is a usage error", t => {
  assert.equal(repo(t).judge("--output=x").status, 2);
});

test("The workflow gives event values to the shell only through env, and holds no secret", () => {
  const workflow = readFileSync(join(root, ".github/workflows/judge.yml"), "utf8");
  assert.doesNotMatch(workflow.slice(workflow.indexOf("run: |")), /\$\{\{/);
  assert.doesNotMatch(workflow, /secrets\.|github\.token|: write/);
});
