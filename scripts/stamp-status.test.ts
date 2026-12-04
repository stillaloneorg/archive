import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const fixtures = resolve(root, "test/fixtures/stamp");
const calendars = ["https://alice.btc.calendar.opentimestamps.org", "https://bob.btc.calendar.opentimestamps.org"];
const now = 1765200000;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();
const hash = (bytes: Buffer) => sha256(bytes).toString("hex");
const read = (cwd: string, path: string) => readFileSync(resolve(cwd, path));
const recorded = (path: string) => read(fixtures, `info/${hash(read(fixtures, path))}.txt`).toString();
const explorer = (height: number): { hash: string; header: string } =>
  JSON.parse(read(fixtures, `explorer/${height}.json`).toString());
const pendingOutput = read(fixtures, "upgrade-pending.txt").toString();
const pendingCode = Number(read(fixtures, "upgrade-pending.code").toString());

function night(t: TestContext, date = "2026-12-06") {
  const cwd = mkdtempSync(resolve(root, "test/.stamp-status-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(resolve(cwd, "proofs"));
  const path = `proofs/${date}/manifest.txt`, ots = path + ".ots", status = `proofs/${date}/status.json`;
  cpSync(resolve(fixtures, `proofs/${date}`), resolve(cwd, `proofs/${date}`), { recursive: true });
  const value = JSON.parse(read(cwd, status).toString());
  const pending = { state: "pending", manifest_sha256: value.manifest_sha256,
    submitted_at: value.submitted_at, calendars: value.calendars };
  writeFileSync(resolve(cwd, status), JSON.stringify(pending, null, 2) + "\n");
  return { cwd, date, path, ots, status, pending };
}

type Reply = { status: number; stdout: string; stderr: string };
type Step = { args: string[]; reply: Reply; effect?: () => void };
function replay(steps: Step[]) {
  let index = 0;
  return {
    run(args: string[]): Reply {
      assert.ok(index < steps.length, "unexpected client call");
      const step = steps[index++];
      assert.deepEqual(args, step.args);
      step.effect?.();
      return step.reply;
    },
    done() { assert.equal(index, steps.length, "all expected client calls were made"); },
  };
}
const info = (ots: string, recording: string): Step => ({ args: ["--no-cache", "info", ots],
  reply: { status: 0, stdout: recorded(recording), stderr: "" } });
function upgrade(ots: string, recording: string, pending = false, effect?: () => void) {
  return replay([
    { args: ["--no-cache", "upgrade", ots], effect,
      reply: pending ? { status: pendingCode, stdout: "", stderr: pendingOutput }
        : { status: 0, stdout: "", stderr: "Success! Timestamp complete\n" } },
    info(ots, recording),
  ]);
}
const noFetch: typeof fetch = async () => { assert.fail("a pending proof must not contact an explorer"); };
function explorerFetch(height: number, value = explorer(height)) {
  const urls: string[] = [];
  const expected = [`https://blockstream.info/api/block-height/${height}`,
    `https://blockstream.info/api/block/${value.hash}/header`];
  const fake: typeof fetch = async (input, options) => {
    const url = String(input instanceof Request ? input.url : input);
    assert.equal(options?.method ?? "GET", "GET");
    assert.equal(url, expected[urls.length], "only the expected explorer GETs are allowed");
    urls.push(url);
    return new Response(urls.length === 1 ? value.hash : value.header, { status: 200 });
  };
  return { fetch: fake, done() { assert.deepEqual(urls, expected); } };
}
function confirmed(pending: object, height: number, value = explorer(height)) {
  return { ...pending, state: "confirmed", height,
    block_time: Buffer.from(value.header, "hex").readUInt32LE(68),
    block_time_source: "Blockstream Explorer", confirmed_at: now };
}
function statusEquals(cwd: string, path: string, value: object) {
  assert.equal(read(cwd, path).toString(), JSON.stringify(value, null, 2) + "\n");
}

test("Status is read from the client's own output", async t => {
  const { readInfo, stampNight, upgradeNight } = await import("./stamp-status.ts");
  const n = night(t);
  rmSync(resolve(n.cwd, n.ots)); rmSync(resolve(n.cwd, n.status));
  const stamp = replay([
    { args: ["stamp", n.path], reply: { status: 0, stdout: "", stderr: "" }, effect() {
      cpSync(resolve(fixtures, "proofs/2026-12-06/manifest.txt.ots"), resolve(n.cwd, n.ots));
    } },
    info(n.ots, "proofs/2026-12-06/manifest.txt.ots"),
  ]);
  assert.equal(stampNight(n.cwd, n.date, { run: stamp.run, now }), `${n.date} stamped`);
  stamp.done();
  statusEquals(n.cwd, n.status, { ...n.pending, submitted_at: now });
  assert.deepEqual(readInfo(recorded("proofs/2026-12-06/manifest.txt.ots")),
    { fileSha256: n.pending.manifest_sha256, calendars, bitcoin: [] });
  const before = read(n.cwd, n.status);
  const stillPending = upgrade(n.ots, "proofs/2026-12-06/manifest.txt.ots", true);
  assert.equal(await upgradeNight(n.cwd, n.date, { run: stillPending.run, fetch: noFetch, now }), `${n.date} pending`);
  stillPending.done();
  assert.deepEqual(read(n.cwd, n.status), before);

  const c = night(t, "2026-12-05");
  const client = upgrade(c.ots, "proofs/2026-12-05/manifest.txt.ots");
  const remote = explorerFetch(900001);
  assert.equal(await upgradeNight(c.cwd, c.date, { run: client.run, fetch: remote.fetch, now }),
    `${c.date} confirmed 900001`);
  client.done(); remote.done();
  statusEquals(c.cwd, c.status, confirmed(c.pending, 900001));
});

test("Two Bitcoin attestations confirm the lowest height", async t => {
  const { readInfo, upgradeNight } = await import("./stamp-status.ts");
  const n = night(t);
  const parsed = readInfo(recorded("two-bitcoin.ots"));
  assert.deepEqual(parsed.calendars, calendars);
  assert.deepEqual(parsed.bitcoin.map(b => b.height).sort((a, b) => a - b), [900002, 900003]);
  for (const entry of parsed.bitcoin) {
    assert.equal(entry.root, Buffer.from(explorer(entry.height).header, "hex").subarray(36, 68).reverse().toString("hex"));
  }
  const client = upgrade(n.ots, "two-bitcoin.ots", false, () => {
    cpSync(resolve(fixtures, "two-bitcoin.ots"), resolve(n.cwd, n.ots));
  });
  const remote = explorerFetch(900002);
  assert.equal(await upgradeNight(n.cwd, n.date, { run: client.run, fetch: remote.fetch, now }), `${n.date} confirmed 900002`);
  client.done(); remote.done();
  statusEquals(n.cwd, n.status, confirmed(n.pending, 900002));
});

test("An explorer header with a different merkle root leaves the night pending", async t => {
  const { upgradeNight } = await import("./stamp-status.ts");
  const n = night(t, "2026-12-05"), before = read(n.cwd, n.status);
  const header = Buffer.from(explorer(900001).header, "hex");
  header[36] ^= 1;
  // Recompute the hash so only the root check, not the block hash check, fails.
  const changed = { hash: sha256(sha256(header)).reverse().toString("hex"), header: header.toString("hex") };
  const client = upgrade(n.ots, "proofs/2026-12-05/manifest.txt.ots"), remote = explorerFetch(900001, changed);
  assert.equal(await upgradeNight(n.cwd, n.date, { run: client.run, fetch: remote.fetch, now }), `${n.date} header not checked`);
  client.done(); remote.done();
  assert.deepEqual(read(n.cwd, n.status), before);
});

test("A failed stamp removes the manifest and partial proof and writes no status", async t => {
  const { stampNight } = await import("./stamp-status.ts");
  const n = night(t);
  rmSync(resolve(n.cwd, n.status)); rmSync(resolve(n.cwd, n.ots));
  const client = replay([{ args: ["stamp", n.path],
    reply: { status: 1, stdout: "", stderr: "calendar unavailable\n" },
    effect() { writeFileSync(resolve(n.cwd, n.ots), "partial proof"); } }]);
  assert.throws(() => stampNight(n.cwd, n.date, { run: client.run, now }), { message: "stamp failed" });
  client.done();
  assert.deepEqual(readdirSync(resolve(n.cwd, `proofs/${n.date}`)), []);
});

test("Upgrade results distinguish complete, still pending and failed", async () => {
  const { upgradeResult } = await import("./stamp-status.ts");
  assert.equal(upgradeResult(0, "Success! Timestamp complete\n"), "complete");
  assert.equal(upgradeResult(pendingCode, pendingOutput), "pending");
  assert.equal(upgradeResult(1, "Invalid timestamp file\n"), "failed");
});

test("A stamp with the wrong detached digest is refused", async t => {
  const { stampNight } = await import("./stamp-status.ts");
  const n = night(t);
  rmSync(resolve(n.cwd, n.status));
  const client = replay([
    { args: ["stamp", n.path], reply: { status: 0, stdout: "", stderr: "" } },
    info(n.ots, "proofs/2026-12-05/manifest.txt.ots"),
  ]);
  assert.throws(() => stampNight(n.cwd, n.date, { run: client.run, now }), { message: "stamp digest" });
  client.done();
  assert.equal(existsSync(resolve(n.cwd, n.status)), false);
});

test("A failed upgrade preserves status and removes backups before and after the client", async t => {
  const { upgradeNight } = await import("./stamp-status.ts");
  const n = night(t), before = read(n.cwd, n.status), proof = read(n.cwd, n.ots);
  writeFileSync(resolve(n.cwd, n.ots + ".bak"), "stale backup");
  const client = replay([{ args: ["--no-cache", "upgrade", n.ots],
    reply: { status: 1, stdout: "", stderr: "Invalid timestamp file\n" }, effect() {
      assert.equal(existsSync(resolve(n.cwd, n.ots + ".bak")), false);
      writeFileSync(resolve(n.cwd, n.ots + ".bak"), "new backup");
    } }]);
  assert.equal(await upgradeNight(n.cwd, n.date, { run: client.run, fetch: noFetch, now }), `${n.date} upgrade failed`);
  client.done();
  assert.equal(existsSync(resolve(n.cwd, n.ots + ".bak")), false);
  assert.deepEqual(read(n.cwd, n.status), before);
  assert.deepEqual(read(n.cwd, n.ots), proof);
});

test("An upgrade refuses a status digest differing from the manifest and preserves its bytes", async t => {
  const { upgradeNight } = await import("./stamp-status.ts");
  const n = night(t);
  writeFileSync(resolve(n.cwd, n.status), JSON.stringify({ ...n.pending, manifest_sha256: "0".repeat(64) }, null, 2) + "\n");
  const before = read(n.cwd, n.status), client = upgrade(n.ots, "proofs/2026-12-06/manifest.txt.ots", true);
  assert.equal(await upgradeNight(n.cwd, n.date, { run: client.run, fetch: noFetch, now }), `${n.date} upgrade failed`);
  client.done();
  assert.deepEqual(read(n.cwd, n.status), before);
});

test("Unsuccessful explorer replies and invalid headers never confirm a night", async t => {
  const { upgradeNight } = await import("./stamp-status.ts");
  for (const variant of ["height unavailable", "header unavailable", "short header", "non-hex header", "wrong hash"]) {
    const n = night(t, "2026-12-05"), before = read(n.cwd, n.status), value = explorer(900001);
    const badHash = "00".repeat(32), selectedHash = variant === "wrong hash" ? badHash : value.hash;
    const urls: string[] = [];
    const fake: typeof fetch = async input => {
      const url = String(input instanceof Request ? input.url : input);
      const expected = urls.length === 0 ? "https://blockstream.info/api/block-height/900001"
        : `https://blockstream.info/api/block/${selectedHash}/header`;
      assert.equal(url, expected); urls.push(url);
      if (urls.length === 1) return new Response(selectedHash, { status: variant === "height unavailable" ? 503 : 200 });
      return new Response(variant === "short header" ? "00" : variant === "non-hex header" ? "zz".repeat(80) : value.header,
        { status: variant === "header unavailable" ? 503 : 200 });
    };
    const client = upgrade(n.ots, "proofs/2026-12-05/manifest.txt.ots");
    assert.equal(await upgradeNight(n.cwd, n.date, { run: client.run, fetch: fake, now }), `${n.date} header not checked`, variant);
    client.done();
    assert.equal(urls.length, variant === "height unavailable" ? 1 : 2, variant);
    assert.deepEqual(read(n.cwd, n.status), before, variant);
  }
});

test("A confirmed night runs neither the client nor fetch", async t => {
  const { upgradeNight } = await import("./stamp-status.ts");
  const n = night(t, "2026-12-05");
  cpSync(resolve(fixtures, "proofs/2026-12-05/status.json"), resolve(n.cwd, n.status));
  const before = read(n.cwd, n.status);
  assert.equal(await upgradeNight(n.cwd, n.date, {
    run() { assert.fail("confirmed proof must not run the client"); }, fetch: noFetch, now,
  }), `${n.date} confirmed`);
  assert.deepEqual(read(n.cwd, n.status), before);
});

test("Info requires a file digest and returns sorted unique calendars", async () => {
  const { readInfo } = await import("./stamp-status.ts");
  assert.throws(() => readInfo("Timestamp:\n"));
  const source = recorded("proofs/2026-12-06/manifest.txt.ots")
    .replaceAll(calendars[0], "CALENDAR").replaceAll(calendars[1], calendars[0]).replaceAll("CALENDAR", calendars[1]);
  const extra = `verify PendingAttestation('${calendars[1]}')\nverify PendingAttestation('${calendars[0]}')\n`;
  assert.deepEqual(readInfo(source + extra), {
    fileSha256: hash(read(fixtures, "proofs/2026-12-06/manifest.txt")), calendars, bitcoin: [],
  });
});
