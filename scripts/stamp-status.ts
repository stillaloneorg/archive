import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Status = {
  state: "pending" | "confirmed"; manifest_sha256: string; submitted_at: number; calendars: string[];
  height?: number; block_time?: number; block_time_source?: string; confirmed_at?: number;
};
type Reply = { status: number | null; stdout: string; stderr: string };
type Client = { run: (args: string[]) => Reply; now: number };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();

export function readInfo(output: string) {
  const fileSha256 = /^File sha256 hash: ([a-f0-9]{64})\s*$/m.exec(output)?.[1];
  if (!fileSha256) throw new Error("info digest");
  const calendars = [...new Set([...output.matchAll(/PendingAttestation\('([^'\r\n]+)'\)/g)].map(match => match[1]))].sort();
  const bitcoin: { height: number; root: string }[] = [];
  let height: number | null = null;
  for (const line of output.split("\n")) {
    const attestation = /BitcoinBlockHeaderAttestation\((\d+)\)/.exec(line);
    if (attestation) {
      if (height !== null) throw new Error("info attestation");
      height = Number(attestation[1]);
      if (!Number.isSafeInteger(height)) throw new Error("info attestation");
    }
    const root = /^\s*# Bitcoin block merkle root ([a-f0-9]{64})\s*$/.exec(line);
    if (root && height !== null) { bitcoin.push({ height, root: root[1] }); height = null; }
  }
  if (height !== null) throw new Error("info attestation");
  return { fileSha256, calendars, bitcoin };
}

export function upgradeResult(code: number | null, output: string): "complete" | "pending" | "failed" {
  return code === 0 ? "complete" : code === 1 && output.includes("Failed! Timestamp not complete") ? "pending" : "failed";
}
function paths(cwd: string, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("bad date");
  const manifest = `proofs/${date}/manifest.txt`, ots = manifest + ".ots";
  return { manifest, ots, status: resolve(cwd, `proofs/${date}/status.json`),
    digest: () => sha256(readFileSync(resolve(cwd, manifest))).toString("hex") };
}
function clientInfo(run: Client["run"], ots: string) {
  const info = run(["--no-cache", "info", ots]);
  if (info.status !== 0) throw new Error("info failed");
  return readInfo(info.stdout);
}
function writeStatus(path: string, status: Status, flag = "w") {
  const ordered: Status = {
    state: status.state, manifest_sha256: status.manifest_sha256, submitted_at: status.submitted_at,
    calendars: status.calendars, height: status.height, block_time: status.block_time,
    block_time_source: status.block_time_source, confirmed_at: status.confirmed_at,
  };
  writeFileSync(path, JSON.stringify(ordered, null, 2) + "\n", { flag });
}

export function stampNight(cwd: string, date: string, { run, now }: Client): string {
  const p = paths(cwd, date);
  if (existsSync(p.status)) throw new Error("stamp exists");
  try {
    if (run(["stamp", p.manifest]).status !== 0) throw new Error("stamp failed");
    const info = clientInfo(run, p.ots), digest = p.digest();
    if (info.fileSha256 !== digest) throw new Error("stamp digest");
    writeStatus(p.status, { state: "pending", manifest_sha256: digest, submitted_at: now, calendars: info.calendars }, "wx");
    return `${date} stamped`;
  } catch (error) {
    rmSync(resolve(cwd, p.manifest), { force: true });
    rmSync(resolve(cwd, p.ots), { force: true });
    throw error;
  }
}

export async function upgradeNight(cwd: string, date: string, { run, fetch: get, now }: Client & { fetch: typeof fetch }): Promise<string> {
  const p = paths(cwd, date), status = JSON.parse(readFileSync(p.status, "utf8")) as Status;
  if (status.state === "confirmed") return `${date} confirmed`;
  const backup = resolve(cwd, p.ots + ".bak");
  rmSync(backup, { force: true });
  let result: Reply;
  try { result = run(["--no-cache", "upgrade", p.ots]); }
  finally { rmSync(backup, { force: true }); }
  if (upgradeResult(result.status, result.stdout + result.stderr) === "failed") return `${date} upgrade failed`;
  const info = clientInfo(run, p.ots), digest = p.digest();
  if (info.fileSha256 !== digest || status.manifest_sha256 !== digest) return `${date} upgrade failed`;
  if (!info.bitcoin.length) return `${date} pending`;
  const lowest = info.bitcoin.reduce((a, b) => a.height <= b.height ? a : b);
  let blockTime: number;
  try {
    const hashReply = await get(`https://blockstream.info/api/block-height/${lowest.height}`, { signal: AbortSignal.timeout(15000) });
    if (!hashReply.ok) return `${date} header not checked`;
    const blockHash = (await hashReply.text()).trim();
    if (!/^[a-f0-9]{64}$/.test(blockHash)) return `${date} header not checked`;
    const headerReply = await get(`https://blockstream.info/api/block/${blockHash}/header`, { signal: AbortSignal.timeout(15000) });
    if (!headerReply.ok) return `${date} header not checked`;
    const hex = (await headerReply.text()).trim();
    if (!/^[a-f0-9]{160}$/.test(hex)) return `${date} header not checked`;
    const header = Buffer.from(hex, "hex");
    if (sha256(sha256(header)).reverse().toString("hex") !== blockHash
      || header.subarray(36, 68).reverse().toString("hex") !== lowest.root) return `${date} header not checked`;
    blockTime = header.readUInt32LE(68);
  } catch { return `${date} header not checked`; }
  writeStatus(p.status, { ...status, state: "confirmed", height: lowest.height, block_time: blockTime,
    block_time_source: "Blockstream Explorer", confirmed_at: now });
  return `${date} confirmed ${lowest.height}`;
}

function realClient(cwd: string): Client {
  const local = resolve(cwd, ".ots/bin/ots"), client = existsSync(local) ? local : "ots";
  return { now: Math.floor(Date.now() / 1000), run(args) {
    const result = spawnSync(client, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (result.error) throw new Error("client failed");
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), cwd = process.cwd();
  if (args.length === 2 && args[0] === "stamp" && /^\d{4}-\d{2}-\d{2}$/.test(args[1])) {
    try { process.stdout.write(stampNight(cwd, args[1], realClient(cwd)) + "\n"); }
    catch { process.stderr.write(`FAIL stamp: ${args[1]}\n`); process.exitCode = 1; }
  } else if (args.length === 1 && args[0] === "upgrade") {
    const proofs = resolve(cwd, "proofs");
    const dates = existsSync(proofs) ? readdirSync(proofs, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)).map(entry => entry.name).sort() : [];
    for (const date of dates) {
      const status = resolve(proofs, date, "status.json");
      if (!existsSync(status)) continue;
      try {
        if (JSON.parse(readFileSync(status, "utf8")).state !== "pending") continue;
        process.stdout.write(await upgradeNight(cwd, date, { ...realClient(cwd), fetch: globalThis.fetch }) + "\n");
      } catch { process.stderr.write(`FAIL upgrade: ${date}\n`); }
    }
  } else { process.stderr.write("FAIL stamp: bad arguments\n"); process.exitCode = 2; }
}
