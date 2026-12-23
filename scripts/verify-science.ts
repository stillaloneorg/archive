import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";

type Mapping = Record<string, any>;
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const owns = (value: object, key: string) => Object.hasOwn(value, key);
const mapping = (value: unknown): value is Mapping => typeof value === "object" && value !== null && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
// Change this list together with the site's src/science/rule.ts by a reviewed pull request.
const topTierModels = ["claude-fable-5-2", "claude-opus-5-5", "claude-opus-5-6", "gpt-6.2-astra", "gpt-6.3-astra"];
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

// A deliberately bounded YAML subset. Unsupported syntax and ambiguous indentation
// fail here, with no parser exception (which could contain answer text) forwarded.
function yaml(text: string): unknown {
  function uncomment(line: string): string {
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (quote === '"' && c === "\\") { i++; continue; }
        if (c === quote) {
          if (quote === "'" && line[i + 1] === "'") { i++; continue; }
          quote = "";
        }
      } else if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,]/.test(line[i - 1]))) quote = c;
      else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
    }
    requireCheck(!quote);
    return line.trimEnd();
  }
  function scalar(value: string): unknown {
    if (value.startsWith('"') || value.startsWith("[") || value.startsWith("{")) return JSON.parse(value);
    if (value.startsWith("'")) {
      requireCheck(/^'(?:[^']|'')*'$/.test(value));
      return value.slice(1, -1).replace(/''/g, "'");
    }
    if (["null", "true", "false"].includes(value)) return JSON.parse(value);
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
      const number = Number(value);
      requireCheck(Number.isFinite(number));
      return number;
    }
    requireCheck(!/^[&*!|>%@`\]},?:]/.test(value) && !/^(?:-(?:\s|$)|.*:(?:\s|$))/.test(value));
    // Do not silently reinterpret YAML scalar spellings outside this subset.
    requireCheck(!/^(?:[-+]?0[xob]|[-+]?\d+(?:\.\d*)?$|[-+]?\.(?:\d|inf|nan)|~$|Null$|NULL$|True$|TRUE$|False$|FALSE$)/i.test(value));
    return value;
  }
  function pair(value: string): [string, string] | null {
    const match = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[A-Za-z0-9_.-]+):(?:\s+(.*)|$)$/.exec(value);
    if (!match) return null;
    const key = match[1].startsWith('"') || match[1].startsWith("'") ? scalar(match[1]) : match[1];
    requireCheck(typeof key === "string" && key !== "<<");
    return [key, match[2] ?? ""];
  }
  const lines: { indent: number; value: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    requireCheck(!/[\t\r\x00-\x08\x0b\x0c\x0e-\x1f]/.test(raw));
    const line = uncomment(raw);
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length, value = line.slice(indent);
    requireCheck(!/^(?:---|\.\.\.|%)(?:\s|$)/.test(value));
    // Expand an inline list mapping into the equivalent indented block.
    if (value.startsWith("- ") && pair(value.slice(2))) {
      lines.push({ indent, value: "-" }, { indent: indent + 2, value: value.slice(2) });
    } else lines.push({ indent, value });
  }
  let cursor = 0;
  function block(indent: number): unknown {
    const list = /^-(?:\s|$)/.test(lines[cursor].value);
    const result: any = list ? [] : Object.create(null);
    while (cursor < lines.length && lines[cursor].indent === indent) {
      const value = lines[cursor++].value;
      if (list) {
        requireCheck(/^-(?:\s|$)/.test(value));
        const tail = value.slice(1).trimStart();
        result.push(tail ? scalar(tail) : cursor < lines.length && lines[cursor].indent > indent
          ? block(lines[cursor].indent) : null);
      } else {
        const entry = pair(value);
        requireCheck(entry && !owns(result, entry[0]));
        const [key, tail] = entry;
        result[key] = tail ? scalar(tail) : cursor < lines.length && lines[cursor].indent > indent
          ? block(lines[cursor].indent) : null;
      }
    }
    return result;
  }
  requireCheck(lines.length > 0 && lines[0].indent === 0);
  const result = block(0);
  requireCheck(cursor === lines.length);
  return result;
}

function verify() {
  const args = process.argv.slice(2), folder = args[0];
  if (args.length !== 1 || !/^science\/[a-z0-9-]+\/[A-Za-z0-9._-]+$/.test(folder)
    || folder.split("/").some(part => part === "." || part === "..")) fail(2);
  const [, project, batchId] = folder.split("/");
  const batchPath = folder + "/batch.yaml", resultsPath = folder + "/results.yaml";
  at("structure", batchPath);
  const batch = yaml(new TextDecoder("utf-8", { fatal: true }).decode(read(batchPath))) as Mapping;
  requireCheck(mapping(batch) && batch.batch === batchId && ["text", "signal"].includes(batch.path)
    && Array.isArray(batch.items) && Array.isArray(batch.results) && batch.results.length > 0
    && batch.results.every(nonempty) && new Set(batch.results).size === batch.results.length
    && !batch.results.includes("none_fits") && !batch.results.includes("cannot_tell"));
  const ids = new Set<string>(), frames = new Set<string>();
  for (const entry of batch.items) {
    requireCheck(mapping(entry) && typeof entry.id === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(entry.id) && !ids.has(entry.id));
    ids.add(entry.id);
    if (batch.path === "signal") {
      requireCheck(Array.isArray(entry.frames) && entry.frames.length > 0);
      for (const frame of entry.frames) {
        requireCheck(mapping(frame) && typeof frame.sha256 === "string" && /^[a-f0-9]{64}$/.test(frame.sha256));
        frames.add(frame.sha256);
      }
    }
  }
  // Every copied frame belongs to the accepted batch; every expected hash has one file.
  const framesPath = folder + "/frames";
  at("frame sha256", framesPath);
  const names = existsSync(framesPath) ? readdirSync(framesPath) : [];
  for (const sha256 of frames) {
    const matches = names.filter(name => name.startsWith(sha256 + "."));
    if (!matches.length) { at("frame sha256", framesPath + "/" + sha256); fail(2); }
    requireCheck(matches.length === 1);
  }
  for (const name of names) {
    // Never echo an untrusted filename or a frame caption.
    at("frame sha256", framesPath);
    const match = /^([a-f0-9]{64})\.(png|jpg|webp)$/.exec(name);
    requireCheck(match && frames.has(match[1]));
    at("frame sha256", framesPath + "/" + name);
    requireCheck(hash(read(framesPath + "/" + name)) === match[1]);
  }

  at("structure", resultsPath);
  const results = JSON.parse(read(resultsPath).toString("utf8"));
  requireCheck(mapping(results) && results.project === project && results.batch === batchId && Array.isArray(results.items)
    && Array.isArray(results.contributors) && results.contributors.every(nonempty));
  at("items", resultsPath);
  requireCheck(results.items.length === ids.size);
  const seen = new Set<string>();
  for (const entry of results.items) {
    requireCheck(mapping(entry) && ids.has(entry.id) && !seen.has(entry.id));
    seen.add(entry.id);
  }
  for (const entry of results.items) {
    const id = entry.id;
    at("structure", resultsPath, id);
    function checkShape(value: unknown, later = false): asserts value is Mapping {
      requireCheck(mapping(value) && /^owner-[1-9]\d*$/.test(value.owner) && nonempty(value.family) && nonempty(value.model)
        && (value.effort === null || typeof value.effort === "string") && nonempty(value.reason) && mapping(value.evidence)
        && (batch.path === "text" ? Array.isArray(value.evidence.quotes) && value.evidence.quotes.every(nonempty)
          : mapping(value.evidence.tests))
        && [...batch.results, "none_fits", ...(later ? ["cannot_tell"] : [])].includes(value.class));
    }
    checkShape(entry.A); checkShape(entry.B);
    const { A, B, C, D } = entry;
    at("independence", resultsPath, id);
    requireCheck(A.owner !== B.owner && A.family !== B.family);
    at("audit", resultsPath, id);
    const audit = batch.path === "text" && parseInt(hash(project + "/" + id).slice(0, 2), 16) < 26;
    requireCheck(entry.audit === audit);
    at("third", resultsPath, id);
    const needsThird = A.class !== B.class || A.class === "none_fits" || B.class === "none_fits" || audit;
    requireCheck(owns(entry, "C") === needsThird);
    if (needsThird) {
      at("structure", resultsPath, id);
      checkShape(C, true);
      at("third independence", resultsPath, id);
      requireCheck(C.owner !== A.owner && C.owner !== B.owner
        && C.model.toLowerCase() !== A.model.toLowerCase() && C.model.toLowerCase() !== B.model.toLowerCase());
      at("top tier", resultsPath, id);
      requireCheck(topTierModels.includes(C.model.toLowerCase()));
    }
    at("fourth", resultsPath, id);
    const needsFourth = needsThird && C.class === "none_fits" && (A.class === "none_fits" || B.class === "none_fits");
    requireCheck(owns(entry, "D") === needsFourth);
    if (needsFourth) {
      at("structure", resultsPath, id);
      checkShape(D, true);
      at("fourth independence", resultsPath, id);
      requireCheck([A, B, C].every(value => D.owner !== value.owner) && D.family !== C.family);
      at("top tier", resultsPath, id);
      requireCheck(topTierModels.includes(D.model.toLowerCase()));
    }
    const outcome = needsFourth ? (D.class === "none_fits" ? "closed" : "person")
      : !needsThird || (C.class !== "cannot_tell" && (C.class === A.class || C.class === B.class)) ? "closed" : "person";
    at("outcome", resultsPath, id);
    requireCheck(entry.outcome === outcome && owns(entry, "decision") === (outcome === "person"));
    let final = needsThird ? C.class : A.class;
    if (outcome === "person") {
      const decision = entry.decision;
      at("person", resultsPath, id);
      // The site numbers owners and the deciding person with one batch-local counter: person-3 is owner-3's account.
      requireCheck(mapping(decision) && [A, B, C, ...(needsFourth ? [D] : [])]
        .every(value => decision.person !== value.owner.replace(/^owner-/, "person-")));
      at("decision", resultsPath, id);
      requireCheck(/^person-[1-9]\d*$/.test(decision.person) && nonempty(decision.choice) && nonempty(decision.reason)
        && [...batch.results, "none_fits", "more_evidence"].includes(decision.final)
        && decision.lead === (decision.final === "none_fits"));
      final = decision.final;
    }
    at("final", resultsPath, id);
    requireCheck(entry.final === final && entry.lead === (final === "none_fits"));
  }
  process.stdout.write(`OK ${folder}\n`);
}

try { verify(); }
catch (error) {
  // Never forward an exception message: parsers may quote document or answer text.
  const safe = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, "?");
  process.stderr.write(`FAIL ${check}: ${safe(file)} ${safe(item)}\n`);
  process.exitCode = error instanceof Failure ? error.code : 1;
}
