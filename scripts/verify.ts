import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { agreedText, Closed, compare, settledText } from "./rules/layout-2.ts";
import type { settle } from "./rules/look-1.ts";
import { readInfo, type Status } from "./stamp-status.ts";

type Page = {
  page: string; settled_at: number; rule: string; look?: string;
  raw: { reader?: string; bytes: number; sha256: string }[];
  choices: { a: [number, number]; b: [number, number]; answer: Closed["answer"]; text?: string; by?: string; reader?: string }[];
};
type Block = {
  id: string; lines: [number, number]; sha256: string;
  a: string; a_receipt: string; b: string; b_receipt: string;
  arbiter: string; arbiter_receipt: string;
  question?: string; answer?: "a" | "b" | "arbiter" | "text"; text?: string; by?: string; lang?: string;
  reader?: string; check?: { reader: string; answer: "cannot_tell"; reason: string };
};
type FilePage = { page: string; position: number; scan: string; sha256: string | null; text: string };
type Rule = { settledText: typeof settledText; compare?: typeof compare; agreedText?: typeof agreedText };
type Look = { settle: typeof settle };
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const owns = (value: object, key: string) => Object.hasOwn(value, key);
let check = "usage", file = "-", item = "-";
class Failure extends Error { code: number = 1; }
function fail(code = 1): never {
  const error = new Failure();
  error.code = code;
  throw error;
}
function at(name: string, path: string, id = "-") { check = name; file = path; item = id; }
function requireCheck(value: unknown): asserts value { if (!value) fail(); }
function read(path: string): Buffer {
  try { return readFileSync(path); }
  catch (error) {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) fail(2);
    throw error;
  }
}
function checkRendered(name: string, path: string, pages: { page: string; text: string }[]) {
  at(name, path, pages[0].page);
  const actual = read(path);
  let offset = 0;
  for (const page of pages) {
    at(name, path, page.page);
    const expected = Buffer.from(page.text);
    requireCheck(actual.subarray(offset, offset + expected.length).equals(expected));
    offset += expected.length;
  }
  requireCheck(offset === actual.length);
}

function checkStamp(folder: string, number: string) {
  type Proof = { path: string; bytes: Buffer; entries: Set<string>; status?: Status; statusInvalid: boolean };
  const proofs: Proof[] = [];
  if (existsSync("proofs")) {
    for (const night of readdirSync("proofs", { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
      .map(entry => entry.name).sort().reverse()) {
      const path = `proofs/${night}/manifest.txt`;
      if (!existsSync(path)) continue;
      at("stamp proof", path);
      const bytes = read(path), entries = new Set<string>();
      let start = 0;
      for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
        entries.add(bytes.subarray(start, end).toString("hex"));
        start = end + 1;
      }
      let status: Status | undefined, statusInvalid = false;
      const statusPath = `proofs/${night}/status.json`;
      if (existsSync(statusPath)) {
        try { status = JSON.parse(readFileSync(statusPath, "utf8")); }
        catch { statusInvalid = true; }
      }
      proofs.push({ path, bytes, entries, status, statusInvalid });
    }
  }
  const used = new Set<Proof>();
  const failures: { code: number; check: string; file: string; item: string }[] = [];
  const record = (code: number, check: string, file: string, item = "-") => failures.push({ code, check, file, item });
  const files = [folder + "/file.yaml", ...readdirSync(folder)
    .filter(entry => entry.startsWith(number + ".")).map(entry => folder + "/" + entry)];
  for (const path of files) {
    at("stamp proof", path);
    const key = Buffer.from(`${hash(read(path))} A ${path}`).toString("hex");
    const matches = proofs.filter(proof => proof.entries.has(key));
    const chosen = matches.find(proof => proof.status?.state === "confirmed") ?? matches[0];
    if (chosen) used.add(chosen);
    else record(3, "stamp pending", path, "waiting-for-the-nightly-stamp");
  }
  for (const proof of used) {
    const ots = proof.path + ".ots", statusPath = dirname(proof.path) + "/status.json";
    if (!existsSync(ots)) record(2, "stamp proof", ots);
    if (!existsSync(statusPath)) record(2, "stamp proof", statusPath);
  }
  // Gather failures so missing evidence always precedes bad evidence and pending coverage.
  const local = resolve(".ots/bin/ots"), client = existsSync(local) ? local : "ots";
  for (const proof of used) {
    const ots = proof.path + ".ots", statusPath = dirname(proof.path) + "/status.json";
    if (!existsSync(ots) || !existsSync(statusPath)) continue;
    const result = spawnSync(client, ["--no-cache", "info", ots], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (result.error) { record(2, "stamp client", ots); continue; }
    const digest = hash(proof.bytes);
    let info: ReturnType<typeof readInfo> | undefined;
    try {
      info = readInfo(result.stdout);
      if (result.status !== 0 || info.fileSha256 !== digest) record(1, "stamp proof", ots);
    } catch { record(1, "stamp proof", ots); }
    if (proof.statusInvalid || !proof.status || proof.status.manifest_sha256 !== digest
      || (proof.status.state === "confirmed" && (!Number.isSafeInteger(proof.status.height) || proof.status.height! <= 0
        || !info?.bitcoin.some(entry => entry.height === proof.status!.height)))) {
      record(1, "stamp status", statusPath);
    }
    else if (proof.status.state !== "confirmed") record(3, "stamp pending", statusPath, "waiting-for-bitcoin");
  }
  for (const code of [2, 1, 3]) {
    const first = failures.find(failure => failure.code === code);
    if (first) { at(first.check, first.file, first.item); fail(code); }
  }
  for (const proof of used) {
    process.stdout.write(`stamp ${proof.path} height ${proof.status!.height}\n${client === local ? ".ots/bin/ots" : "ots"} verify ${proof.path}.ots\n`);
  }
}

// The third reading of a page with a look is the JSON of one answer for each place where the readings differ.
function replayLook(page: Page, a: string, b: string, third: string | undefined, layout: Rule, look: Look) {
  requireCheck(third !== undefined && layout.compare && layout.agreedText);
  const places = [...page.choices].sort((x, y) => x.a[0] - y.a[0] || x.b[0] - y.b[0]);
  const answers = JSON.parse(third);
  requireCheck(Array.isArray(answers) && JSON.stringify(answers) === third && answers.length === places.length
    && answers.every(answer => answer === null || typeof answer === "string"));
  const span = ({ a, b }: Page["choices"][number]) => ({ a_start: a[0], a_end: a[1], b_start: b[0], b_end: b[1] });
  const text = layout.agreedText(a, b, [...layout.compare(a, b).fromB.map(span => ({ span, side: "B" as const })),
    ...places.map((place, n) => ({ span: span(place), text: `⟦${n + 1}⟧` }))]);
  const bytesA = Buffer.from(a), bytesB = Buffer.from(b);
  const sides = places.map(place => ({ a: bytesA.subarray(...place.a).toString(), b: bytesB.subarray(...place.b).toString() }));
  for (const [n, outcome] of look.settle(text, sides, answers, { a, b }).entries()) {
    const choice = places[n];
    requireCheck(outcome ? owns(choice, "reader") && choice.answer === outcome.answer
      && (outcome.answer !== "text" || choice.text === outcome.text) : !owns(choice, "reader"));
  }
}

async function verify() {
  const args = process.argv.slice(2);
  let stamp = false;
  if ((args.length === 2 || args.length === 4) && args[1] === "--stamp") {
    stamp = true; args.splice(1, 1);
  } else if (args.length === 4 && args[3] === "--stamp") {
    stamp = true; args.splice(3, 1);
  }
  if (args.length !== 1 && !(args.length === 3 && args[1] === "--scans" && args[2])) fail(2);
  const document = args[0];
  // Keep diagnostics to paths and derived identifiers, even for malformed evidence.
  if (!/^(?:[^/\x00-\x1f\x7f]+\/){3,}d\d{3,}$/.test(document)
    || document.split("/").some(part => part === "." || part === "..")) fail(2);
  const folder = dirname(document), number = basename(document);
  const path = (suffix: string) => document + suffix;
  const auditPath = path(".audit.json"), manifestPath = folder + "/file.yaml";

  // D-8.1: the manifest, range and document's complete set of files.
  at("structure", manifestPath);
  const manifest = JSON.parse(read(manifestPath).toString("utf8")) as {
    file: string; pages: FilePage[]; cut: { document: string; first: number; last: number }[];
  };
  requireCheck(manifest && Array.isArray(manifest.pages) && Array.isArray(manifest.cut));
  const cuts = manifest.cut.filter(c => c.document === number);
  requireCheck(cuts.length === 1);
  const cut = cuts[0];
  requireCheck(Number.isSafeInteger(cut.first) && Number.isSafeInteger(cut.last) && cut.first > 0 && cut.last >= cut.first);
  const range = manifest.pages.filter(p => p.position >= cut.first && p.position <= cut.last);
  // TODO(site row 13, review F5): require `text === "publish"` only for documents whose own `dNNN.*` files the pull request
  // changes; today a page held after an earlier document landed turns every later pull request of the same file red.
  requireCheck(range.length === cut.last - cut.first + 1
    && range.every((p, i) => p.position === cut.first + i && /^p\d{3,}$/.test(p.page) && p.text === "publish")
    && new Set(range.map(p => p.page)).size === range.length);
  at("structure", auditPath);
  const audit = JSON.parse(read(auditPath).toString("utf8")) as {
    document: string; language: string; pages: Page[]; readers?: Record<string, unknown>;
    english?: { source_pages: { page: string; settled_at: number }[]; blocks: Block[]; translators?: string[]; arbiter?: string };
  };
  requireCheck(audit && typeof audit.language === "string" && Array.isArray(audit.pages));
  requireCheck(manifest.file === basename(dirname(folder)) + "/" + basename(folder)
    && audit.document === manifest.file + "/" + number);
  requireCheck(equal(audit.pages.map(p => p.page), range.map(p => p.page)));
  const language = audit.language.toLowerCase();
  const listed = (id: unknown) => typeof id === "string" && typeof audit.readers === "object" && audit.readers !== null
    && !Array.isArray(audit.readers)
    && owns(audit.readers, id);
  const english = language !== "en" && !language.startsWith("en-");
  const allowed = [".md", ".raw-1.md", ".raw-2.md", ".raw-3.md", ".audit.json", ".description.md", ...(english ? [".en.md"] : [])];
  for (const entry of readdirSync(folder)) {
    if (entry.startsWith(number + ".") && !allowed.includes(entry.slice(number.length))) {
      at("structure", folder + "/" + entry);
      fail();
    }
  }
  const descriptionPath = path(".description.md");
  if (existsSync(descriptionPath)) {
    at("structure", descriptionPath);
    const description: Record<string, unknown> = Object.create(null);
    try {
      const lines = read(descriptionPath).toString("utf8").split(/\r?\n/), end = lines.indexOf("---", 1);
      requireCheck(lines[0] === "---" && end > 0);
      for (const line of lines.slice(1, end)) {
        const match = /^([a-z][a-z0-9-]*): (.+)$/.exec(line);
        requireCheck(match);
        description[match[1]] = JSON.parse(match[2]);
      }
    } catch { fail(); }
    // OKF 0.2: a source is an entry with its `resource`, and `generated` says when. The older form, a list of paths, stays
    // valid until the shared fixture moves to the new one.
    const sources = Array.isArray(description.sources) ? description.sources as unknown[] : [];
    const older = sources.every(source => typeof source === "string");
    const resources = older ? sources : sources.map(source => (source as { resource?: unknown } | null)?.resource);
    const generated = description.generated as { by?: unknown; at?: unknown } | null | undefined;
    requireCheck(description.type === "Archival document"
      && typeof description.resource === "string" && description.resource.endsWith("/" + document.split("/").slice(-3).join("/"))
      && resources.every(resource => typeof resource === "string" && resource) && resources.includes(number + ".md")
      && (older || typeof generated?.by === "string" && generated.by !== "" && typeof generated.at === "string"
        && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(generated.at) && !Number.isNaN(Date.parse(generated.at))));
  }
  at("structure", auditPath);
  requireCheck(english || !owns(audit, "english"));
  for (const page of audit.pages) {
    at("structure", auditPath, page.page);
    requireCheck(Number.isSafeInteger(page.settled_at) && Array.isArray(page.raw) && [2, 3].includes(page.raw.length)
      && page.raw.every(r => Number.isSafeInteger(r.bytes) && r.bytes >= 0 && /^[a-f0-9]{64}$/.test(r.sha256))
      && Array.isArray(page.choices));
  }
  const third = audit.pages.some(page => page.raw.length === 3);
  at("structure", path(".raw-3.md"));
  requireCheck(existsSync(path(".raw-3.md")) === third);

  // D-8.2: lengths, rather than marker searches, delimit arbitrary raw bytes.
  const raw: string[][] = [[], [], []];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let side = 0; side < (third ? 3 : 2); side++) {
    const rawPath = path(`.raw-${side + 1}.md`);
    at("raw framing", rawPath);
    const bytes = read(rawPath);
    let offset = 0;
    const pages = audit.pages.filter(page => side < page.raw.length);
    for (const page of pages) {
      at("raw framing", rawPath, page.page);
      const marker = Buffer.from(`=== ${page.page} ===\n`);
      requireCheck(bytes.subarray(offset, offset + marker.length).equals(marker));
      offset += marker.length;
      const end = offset + page.raw[side].bytes;
      requireCheck(end < bytes.length && bytes[end] === 10);
      const text = bytes.subarray(offset, end);
      at("raw sha256", rawPath, page.page);
      requireCheck(hash(text) === page.raw[side].sha256);
      raw[side].push(decoder.decode(text));
      offset = end + 1;
    }
    at("raw framing", rawPath, pages.at(-1)!.page);
    requireCheck(offset === bytes.length);
  }

  // D-8.3: import from this verifier's own tree, including when run from a PR base.
  // Layout and look rules share the folder, so each name must be of its own kind.
  const rules = new Map<string, Rule>(), looks = new Map<string, Look>();
  async function load<T>(loaded: Map<string, T>, name: unknown, kind: RegExp, entry: keyof T) {
    if (typeof name !== "string" || !kind.test(name)) fail(2);
    if (loaded.has(name)) return;
    const rulePath = resolve(import.meta.dirname, "rules", name + ".ts");
    if (!existsSync(rulePath)) fail(2);
    let module: T;
    try { module = await import(pathToFileURL(rulePath).href); } catch { fail(2); }
    if (typeof module[entry] !== "function") fail(2);
    loaded.set(name, module);
  }
  for (const page of audit.pages) {
    at("rule", auditPath, page.page);
    await load(rules, page.rule, /^layout-\d+$/, "settledText");
    if (owns(page, "look")) await load(looks, page.look, /^look-\d+$/, "settle");
  }

  // D-8.4: the rule enforces a bijection between choices and open items.
  const thirds = audit.pages.filter(page => page.raw.length === 3);
  const texts: { page: string; text: string }[] = [];
  const original: { page: string; text: string }[] = [];
  for (const [i, page] of audit.pages.entries()) {
    at("settlement", auditPath, page.page);
    for (const choice of page.choices) {
      if (owns(choice, "reader")) requireCheck(typeof choice.reader === "string" && choice.reader.length > 0
        && !owns(choice, "by") && (["a", "b"].includes(choice.answer) ? !owns(choice, "text")
          : choice.answer === "text" && owns(page, "look"))
        && choice.reader === page.raw[2]?.reader);
      else requireCheck(typeof choice.by === "string" && choice.by.length > 0);
    }
    const lines: Closed[] = page.choices.map(c => ({ a_start: c.a[0], a_end: c.a[1],
      b_start: c.b[0], b_end: c.b[1], status: "decided", answer: c.answer, text: c.text ?? null }));
    const { text } = rules.get(page.rule)!.settledText(raw[0][i], raw[1][i], page.rule, lines);
    if (owns(page, "look")) replayLook(page, raw[0][i], raw[1][i], raw[2][thirds.indexOf(page)],
      rules.get(page.rule)!, looks.get(page.look!)!);
    texts.push({ page: page.page, text });
    original.push({ page: page.page, text: `=== ${page.page} ===\n` + text.split("\n").map((line, n) =>
      line === "" ? "\n" : line + `  <!-- l${n + 1} -->\n`).join("") });
  }
  checkRendered("original", path(".md"), original);

  // D-8.5: derive the English source blocks using translation.ts's blocks rule.
  if (english) {
    at("english source", auditPath);
    const evidence = audit.english;
    requireCheck(evidence && Array.isArray(evidence.source_pages) && evidence.source_pages.length === audit.pages.length
      && evidence.source_pages.every((p, i) => p.page === audit.pages[i].page && p.settled_at === audit.pages[i].settled_at));
    const blocks: { id: string; page: string; lines: [number, number]; sha256: string }[] = [];
    for (const { page, text } of texts) {
      const lines = text.split("\n");
      for (let start = 0; start < lines.length;) {
        if (!lines[start].trim()) { start++; continue; }
        let end = start + 1;
        while (end < lines.length && end - start < 4 && lines[end].trim()) end++;
        blocks.push({ id: manifest.file + "/" + page + "/l" + (start + 1), page,
          lines: [start + 1, end], sha256: hash(lines.slice(start, end).join("\n")) });
        start = end;
      }
    }
    at("english blocks", auditPath);
    requireCheck(Array.isArray(evidence.blocks) && evidence.blocks.length === blocks.length);
    if (!blocks.length) requireCheck(!owns(evidence, "translators") && !owns(evidence, "arbiter"));
    const translations: string[] = [];
    for (const [i, source] of blocks.entries()) {
      at("english blocks", auditPath, source.id);
      const block = evidence.blocks[i];
      requireCheck(block && block.id === source.id && equal(block.lines, source.lines) && block.sha256 === source.sha256);
      at("english receipt", auditPath, source.id);
      for (const draft of ["a", "b", "arbiter"] as const) {
        requireCheck(typeof block[draft] === "string"
          && block[draft + "_receipt"] === hash(JSON.stringify([block[draft], draft === "arbiter" ? block.question ?? null : null])));
      }
      at("english decision", auditPath, source.id);
      const flags = ["question", "answer", "by", "reader", "lang", "check", "text"] as const;
      const flagged = owns(block, "question");
      requireCheck(flagged || flags.every(key => !owns(block, key)));
      let text = block.arbiter;
      if (flagged) {
        requireCheck(["question", "answer", "lang"].every(key => typeof block[key] === "string" && block[key].length > 0)
          && owns(block, "by") !== owns(block, "reader"));
        const decider = owns(block, "reader") ? block.reader : block.by;
        requireCheck(typeof decider === "string" && decider.length > 0);
        if (owns(block, "reader")) requireCheck(["a", "b", "arbiter"].includes(block.answer!) && !owns(block, "check")
          && listed(block.reader));
        if (owns(block, "check")) {
          const checked = block.check;
          requireCheck(owns(block, "by") && checked && Object.keys(checked).length === 3
            && typeof checked.reader === "string" && checked.reader.length > 0 && checked.answer === "cannot_tell"
            && typeof checked.reason === "string" && Array.from(checked.reason).length >= 1 && Array.from(checked.reason).length <= 500
            && listed(checked.reader));
        }
        requireCheck(["a", "b", "arbiter", "text"].includes(block.answer!));
        text = block.answer === "text" ? block.text! : block[block.answer!];
        requireCheck(typeof text === "string");
      }
      requireCheck(text.trim());
      const [first, last] = source.lines;
      translations.push(`<!-- l${first}${first === last ? "" : "-l" + last} -->\n` + text + "\n\n");
    }
    const rendered: { page: string; text: string }[] = [];
    for (const page of audit.pages) {
      let text = `=== ${page.page} ===\n`;
      blocks.forEach((block, i) => { if (block.page === page.page) text += translations[i]; });
      rendered.push({ page: page.page, text });
    }
    checkRendered("english", path(".en.md"), rendered);
  }

  // D-8.6: only the shown pages of this document have local scan fingerprints.
  if (args.length === 3) {
    for (const page of range.filter(p => p.scan === "shown")) {
      const png = resolve(args[2], page.page + ".png"), jpg = resolve(args[2], page.page + ".jpg");
      const scanPath = existsSync(png) ? png : existsSync(jpg) ? jpg : png;
      at("scan sha256", scanPath, page.page);
      requireCheck(hash(read(scanPath)) === page.sha256);
    }
  } else process.stdout.write("scan fingerprints not checked\n");
  if (stamp) checkStamp(folder, number);
  process.stdout.write(`OK ${document}\n`);
}

try { await verify(); }
catch (error) {
  // Never forward an exception message: parsers and rules may quote document text.
  const safe = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, "?");
  process.stderr.write(`FAIL ${check}: ${safe(file)} ${safe(item)}\n`);
  process.exitCode = error instanceof Failure ? error.code : 1;
}
