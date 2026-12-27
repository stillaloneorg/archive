# Still Alone · archive

This is the text archive for stillalone.org. It holds the project’s validated transcriptions of public government UAP files, their translations and the evidence needed to check each reading.

The first document was published on 23 December 2026: `us/us-bluebook/28921348/d009.md`. The site opens one pull request per finished document or science batch and merges it itself once the verifier passes. Nobody updates or pushes to a `publish/…` branch, and "Require branches to be up to date before merging" stays off: the site counts a merge only when the pull request's head is still its own commit.

## Layout

One folder per country, then one per project and holder file, for example `br/br-an/ARX.0.0.197/`:

| File | Holds |
| --- | --- |
| `file.yaml` | The file’s pages in order, with each scan’s address and SHA-256, the current cut into documents, retired document ids and the commit of the index page list. Written as JSON, which is valid YAML. |
| `dNNN.md` | The settled text, page by page, each non-empty line followed by its line id (`<!-- l3 -->`). |
| `dNNN.en.md` | The English, block by block. Only for a document not in English. |
| `dNNN.raw-1.md`, `dNNN.raw-2.md` | The two independent readings, byte for byte. |
| `dNNN.raw-3.md` | The third reading, for the pages a third agent checked; absent when none did. For a page whose audit names a `look`, it is a JSON array with the third agent’s answer at each place where the two readings differ, in page order (`null`: place not found). |
| `dNNN.audit.json` | The readers, every decision on a line, the English drafts with their receipts and decisions, and the people credited, by handle. |
| `dNNN.description.md` | The document's description: front matter of `key: <JSON>` lines (the title the site built, the settled facts, the values as printed, which summary is shown and why, the collection's named cases, and every reader's and the check's raw description), then the shown summary. Absent for a document published without a description. The verifier checks its form, its `resource` and its `sources`, not the settled values. |

A choice or an English decision names `reader` when an agent's check made it.

A line is cited as `<file>/pNNN/lN`, for example `br-an/ARX.0.0.197/p003/l3`. To freeze its wording, give the commit too. Scans live in object storage, never here.

## How to verify a document

You need Git and Node.js 24. Nothing else is installed.

First try it on the invented test document that ships with the verifier, from the repository root:

```sh
cd test/fixtures
node ../../scripts/verify.ts br/br-test/INVENTED.0.0.1/d001
```

It prints `scan fingerprints not checked` and `OK br/br-test/INVENTED.0.0.1/d001` and exits 0.

Then a published document. `<commit>` is the commit named where you found the document: the landed commit in its citation, or the merge commit of its pull request.

```sh
git clone https://github.com/stillaloneorg/archive.git
cd archive
git checkout <commit>
node scripts/verify.ts br/br-an/ARX.0.0.197/d001
```

The verifier re-runs the comparison that settled the text (`scripts/rules/<rule>.ts` for the rule each page’s audit names, `layout-2`, `layout-3`, `layout-4`, `layout-5` or `layout-6`, each a byte copy of the site’s code, pinned in `scripts/rules/SHA256SUMS`) on the two raw readings, applies the recorded decisions and requires the result to equal `dNNN.md` byte for byte. For a document not in English it also checks each translation receipt and rebuilds `dNNN.en.md`. On a page whose audit names a `look`, it also replays that rule (`scripts/rules/look-1.ts` or `look-2.ts`, pinned in the same way) on the three raw readings: each place the rule closes must equal the recorded choice, and each place it leaves open must be a person’s. Add `--scans <dir>` with the page images named `pNNN.png` or `pNNN.jpg` to check their fingerprints.

Exit codes: `0` everything matches; `1` a check failed (the line names the check, the file and the page or block, never text); `2` usage, a missing file or an unknown rule.

`OK` proves that a document's files agree with each other: the settled text and the English follow from the raw readings, the decisions and the receipts in the same commit. It does not prove where they came from, since a consistent rewrite of all of them also passes; provenance comes from the SHA-256s the site publishes for each document's files and the nightly stamps (below).

Every pull request to `main` runs `.github/workflows/verify.yml`: the scripts’ own tests, the instruction-file comparison, and the base commit’s verifier on every document the pull request touches. A green check on a pull request that changes `.github/` or `scripts/` proves nothing about documents or science batches. A red check on a document pull request can come from an earlier document of the same holder file, not the new one: a changed `file.yaml` makes the check verify every document in the folder again, and a page held after its document was published fails the page-text check. @fredestante then reads which document the failing line names, and either merges on that red check or has the held text removed first.

That check runs the pull request's own workflow file and tests, so a stranger's pull request can turn it green. `.github/workflows/judge.yml` is the one to read: it runs from `main`, fetches the pull request's head commit as data and runs none of its code, and `scripts/judge.ts` there runs `main`'s two verifiers on every document and science batch the pull request touches. It refuses a symbolic link, a submodule, an unsafe path and the deletion or renaming of a published file.

A green `judge` proves that the touched documents and science batches pass `main`'s verifiers, and no more: not where they came from, and nothing about the files it lists as `NOT JUDGED` (scripts, workflows, this README, `proofs/` and every other file no verifier reads), which a person must read before merging. The verifiers check only the form of a description and part of `file.yaml`, so a person reads changes to those two as well. A pull request that changes `.github/` can add its own check named `judge`; open the run and see that it is of `judge.yml` on `pull_request_target`. `judge` is not a required check: no workflow runs on the nightly stamp's pull request, so requiring it would block that one. To judge a commit by hand, from a clean checkout of `main` that has fetched it, run `node scripts/judge.ts <commit>` with its full 40-digit id (`0` passed, `1` failed or refused, `2` usage).

## How to verify a science batch

Run `node scripts/verify-science.ts science/<project>/<batch>` from the archive root. The folder holds the accepted `batch.yaml`, `results.yaml` and, for a signal batch, `frames/<sha256>.<ext>`. Try `science/text-test/example` or `science/signal-test/example` from `test/fixtures` with `node ../../scripts/verify-science.ts`.

The verifier checks frame fingerprints, the item list, independent owners and models, the third check's eligibility, the independent top-tier fourth check required to confirm a lead, a deciding person who owns none of the item's checks (`person-N` and `owner-N` share one numbering per batch, so `person-3` is `owner-3`'s account), the decision rule, final classes and deterministic text audits. It prints only paths and item ids. Exit codes are `0` for a match, `1` for a failed check and `2` for usage or a missing file. The input reader accepts block YAML with plain or quoted scalars, comments and JSON flow values; other YAML syntax fails closed. Results are JSON, a YAML subset.

Every pull request also runs the science verifier's tests and the base commit's science verifier on each science batch folder it touches. The top-tier model list changes together with the site's `src/science/rule.ts` by a reviewed pull request. As with documents, agreement between these files does not prove their provenance.

## How to check a document's stamp

Once a night, `.github/workflows/stamp.yml` lists every file that changed on `main` since the previous list, with the SHA-256 of its bytes, in `proofs/<date>/manifest.txt`, and stamps that list in Bitcoin through the free OpenTimestamps calendars. The proof is `proofs/<date>/manifest.txt.ots`; `proofs/<date>/status.json` records when it was sent, which calendars answered and, once the proof names a Bitcoin block whose header was checked, its height and time. A stamp proves that the listed bytes existed before that block. The same workflow runs in `archive` and `archive-staging`.

You need Git, Node.js 24, Python 3 and, for the last step, your own Bitcoin node (a pruned one is enough). From a clone, check out `main` or any commit that holds the confirmed proofs:

```sh
git clone https://github.com/stillaloneorg/archive && cd archive
python3 -m venv .ots && .ots/bin/pip install --require-hashes -r scripts/stamp-requirements.txt
node scripts/verify.ts br/br-an/ARX.0.0.197/d001 --stamp
.ots/bin/ots verify proofs/2026-12-04/manifest.txt.ots
```

The second line installs the OpenTimestamps reference client and every library it uses, each pinned by its SHA-256. With `--stamp` the verifier finds, for each of the document's files, a manifest listing its exact path and SHA-256, checks with the client's `ots info` that the proof commits to that manifest, that `status.json` names the same manifest and says `confirmed`, and that the proof holds a Bitcoin attestation at the height `status.json` gives, and prints the `ots verify` command for each manifest it used (with the client's path when it is the one in `.ots/bin`). Exit codes: `0` every file is in a confirmed manifest whose proof names that block; `1` a hash or digest differs; `2` usage or a missing file (a missing proof or client included); `3` pending: a file is in no manifest yet (`waiting-for-the-nightly-stamp`) or its manifest's proof is not yet in Bitcoin (`waiting-for-bitcoin`). `ots verify` then checks the proof against your own node and prints the block's time; without a node it can only say that one is needed. The block time the site shows comes from Blockstream Explorer and says so; your node is the check.

The stamp pull request touches only `proofs/` and carries every night not yet merged; @fredestante merges it. Because the workflow opens it with its own token, `verify.yml` does not run on it; `stamp.yml` runs the scripts' tests before it commits, then copies those tested scripts out of the checkout and runs only the copies, so a commit on `stamp/nightly` runs no code. A night whose stamp fails leaves no manifest behind. If a proof names a block whose header the explorer contradicts (a lying calendar or a reorganisation), the upgrade leaves the night pending for good and the site reports `proof overdue` after 72 hours; recovery is by hand, on a branch: remove that night's `manifest.txt.ots` and `status.json`, run `node scripts/stamp-status.ts stamp <date>` to stamp the same manifest again, and merge the result.

## Attribution

Still Alone, <document id>, <link to the files at the commit you used>, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), <describe any changes>. Source documents keep their own terms (`LICENSE-CONTENT.md`). The scripts are under the Apache License 2.0 (`LICENSE`).

## Run and check locally

From the repository root:

```sh
node --test scripts/verify-science.test.ts scripts/verify.test.ts scripts/manifest.test.ts scripts/stamp-status.test.ts scripts/judge.test.ts
cmp CLAUDE.md AGENTS.md
git -C "$PWD" diff --check
```

## Deploy

This repository has no deployment. Only `stillaloneorg/site` deploys.

## Where to change what

The document verifier is `scripts/verify.ts`, its tests `scripts/verify.test.ts`; the science verifier is `scripts/verify-science.ts`, its tests `scripts/verify-science.test.ts` and its invented batches `test/fixtures/science/`; the comparison copies `scripts/rules/`, the shared test document `test/fixtures/`, the pull request check `.github/workflows/verify.yml`; the check that runs no code from the pull request `.github/workflows/judge.yml`, with `scripts/judge.ts` and its tests `scripts/judge.test.ts`. The nightly stamp is `.github/workflows/stamp.yml`, with `scripts/manifest.ts` (the list of changed files), `scripts/stamp-status.ts` (stamp, upgrade and `status.json`), the pinned client `scripts/stamp-requirements.txt`, their tests and the fixtures in `test/fixtures/stamp/` (built offline by `make-proofs.py`). A change to the comparison’s behaviour takes a new rule name and a new copy, in the same change on the site and here. Edit contribution rules in `CONTRIBUTING.md`, agent instructions in both `CLAUDE.md` and `AGENTS.md`, and decision records in `docs/decisions.md`. The content terms and attribution form are in `LICENSE-CONTENT.md`.
