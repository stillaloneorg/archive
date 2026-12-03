# Still Alone · archive

This is the text archive for stillalone.org. It holds the project’s validated transcriptions of public government UAP files, their translations and the evidence needed to check each reading.

The repository is private and being set up. Nothing has been published yet. The site opens one pull request per finished document; @fredestante merges each one after the verifier passes.

## Layout

One folder per country, then one per project and holder file, for example `br/br-an/ARX.0.0.197/`:

| File | Holds |
| --- | --- |
| `file.yaml` | The file’s pages in order, with each scan’s address and SHA-256, the current cut into documents, retired document ids and the commit of the index page list. Written as JSON, which is valid YAML. |
| `dNNN.md` | The settled text, page by page, each non-empty line followed by its line id (`<!-- l3 -->`). |
| `dNNN.en.md` | The English, block by block. Only for a document not in English. |
| `dNNN.raw-1.md`, `dNNN.raw-2.md` | The two independent readings, byte for byte. |
| `dNNN.audit.json` | The readers, every decision on a line, the English drafts with their receipts and decisions, and the people credited, by handle. |

A line is cited as `<file>/pNNN/lN`, for example `br-an/ARX.0.0.197/p003/l3`. To freeze its wording, give the commit too. Scans live in object storage, never here.

## How to verify a document

You need Git and Node.js 24. Nothing else is installed.

```sh
git clone https://github.com/stillaloneorg/archive.git
cd archive
git checkout <commit>
node scripts/verify.ts br/br-an/ARX.0.0.197/d001
```

The verifier re-runs the comparison that settled the text (`scripts/rules/layout-2.ts`, a byte copy of the site’s code, pinned in `scripts/rules/SHA256SUMS`) on the two raw readings, applies the recorded decisions and requires the result to equal `dNNN.md` byte for byte. For a document not in English it also checks each translation receipt and rebuilds `dNNN.en.md`. Add `--scans <dir>` with the page images named `pNNN.png` or `pNNN.jpg` to check their fingerprints.

Exit codes: `0` everything matches; `1` a check failed (the line names the check, the file and the page or block, never text); `2` usage, a missing file or an unknown rule.

Every pull request to `main` runs `.github/workflows/verify.yml`: the scripts’ own tests, the instruction-file comparison, and the base commit’s verifier on every document the pull request touches.

## Attribution

Still Alone, <document id>, <link to the files at the commit you used>, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), <describe any changes>. Source documents keep their own terms (`LICENSE-CONTENT.md`). The scripts are under the Apache License 2.0 (`LICENSE`).

## Run and check locally

From the repository root:

```sh
node --test scripts/
cmp CLAUDE.md AGENTS.md
git -C "$PWD" diff --check
```

## Deploy

This repository has no deployment. Only `stillaloneorg/site` deploys.

## Where to change what

The verifier is `scripts/verify.ts`, its tests `scripts/verify.test.ts`, the comparison copies `scripts/rules/`, the shared test document `test/fixtures/`, the pull request check `.github/workflows/verify.yml`. A change to the comparison’s behaviour takes a new rule name and a new copy, in the same change on the site and here. Edit contribution rules in `CONTRIBUTING.md`, agent instructions in both `CLAUDE.md` and `AGENTS.md`, and decision records in `docs/decisions.md`. The content terms and attribution form are in `LICENSE-CONTENT.md`.
