# Working on the Still Alone archive

## Golden rules

- Every commit carries a `Signed-off-by:` line from the responsible person. The operator signs for work written by an agent.
- Keep secrets out of the repository, commit messages and logs.
- @fredestante approves every proposal and personally merges changes to `main`.
- Every change to `main` goes through a pull request. Never force-push to `main`.
- Follow these merge rules while private. GitHub's free plan may not enforce them on private repositories. Enable the rules in settings when the repository becomes public.

## Where things live

Use one folder per country in this single archive. Group documents by the holder’s collection and file references. Keep the validated text, translation, tags, both raw readings and the audit together. Record scan addresses, fingerprints and page order in `file.yaml`. Scans live in object storage.

Each holder file's folder is `<country>/<project>/<holder file>/`: `file.yaml`, and per document `dNNN.md`, `dNNN.en.md` (not for an English project), `dNNN.raw-1.md`, `dNNN.raw-2.md`, `dNNN.raw-3.md` (when a third agent read a page), `dNNN.audit.json` and, for a described document, `dNNN.description.md`. The site writes them; nobody edits them by hand.

| Change | File |
| --- | --- |
| Verifier | `scripts/verify.ts` |
| Verifier tests | `scripts/verify.test.ts` |
| Science verifier and tests | `scripts/verify-science.ts`, `scripts/verify-science.test.ts` |
| Invented science batches | `test/fixtures/science/` |
| Comparison copies and their sums | `scripts/rules/`, `scripts/rules/SHA256SUMS` |
| Shared test document | `test/fixtures/` (same bytes as the site's `test/fixtures/archive/`) |
| Pull request check | `.github/workflows/verify.yml` |
| Pull request check that runs no code from the pull request | `.github/workflows/judge.yml` |
| What that check chooses and refuses | `scripts/judge.ts`, `scripts/judge.test.ts` |
| Nightly stamp workflow (the same file in `archive` and `archive-staging`) | `.github/workflows/stamp.yml` |
| Nightly manifest of changed files | `scripts/manifest.ts`, `scripts/manifest.test.ts` |
| Stamp, upgrade and `status.json` | `scripts/stamp-status.ts`, `scripts/stamp-status.test.ts` |
| Pinned OpenTimestamps client and its dependencies | `scripts/stamp-requirements.txt` |
| Stamp test fixtures and their offline generator | `test/fixtures/stamp/` (`make-proofs.py`) |
| Nightly proofs (written only by the stamp workflow) | `proofs/<date>/manifest.txt`, `manifest.txt.ots`, `status.json` |
| Script licence | `LICENSE` (Apache 2.0) |
| Line ends | `.gitattributes` (`* -text`: Git never converts them) |

Science batches live in `science/<project>/<batch>/`: accepted `batch.yaml`, JSON `results.yaml` and, for signals, `frames/<sha256>.<ext>`. The site writes them. The science verifier requires an independent top-tier fourth check to confirm a lead. It keeps its own top-tier model list, changed together with the site's `src/science/rule.ts` by a reviewed pull request.

Record accepted decisions in `docs/decisions.md`. Use `LICENSE-CONTENT.md` for attribution.

## Invariants

- Nothing needed to check a document lives only in the database; finished text, raw readings, audit and proofs live in Git.
- Hidden test pages and contest hold-out data are in no repository. Name a test set only by its fingerprint.
- No secret in the repository.
- Staging and production never share a database, a bucket or a repository.
- `scripts/rules/<rule>.ts` is a byte copy of the site's comparison for that rule; a change in behaviour takes a new rule name.

## Voice of the copy

Use dry, exact British English. Preserve original spelling in transcriptions.

## Run and verify

From the repository root, with Node.js 24, run the verifier's tests, compare the instruction files and check the patch for whitespace errors. Verify one document with `node scripts/verify.ts <country>/<project>/<file>/dNNN` (exit 0 match, 1 a failed check, 2 usage or a missing file); add `--stamp`, with the pinned client installed in `.ots/`, to check its nightly stamp (exit 3 pending).

```sh
node --test scripts/verify-science.test.ts scripts/verify.test.ts scripts/manifest.test.ts scripts/stamp-status.test.ts scripts/judge.test.ts
cmp CLAUDE.md AGENTS.md
git -C "$PWD" diff --check
```

Verify one science batch with `node scripts/verify-science.ts science/<project>/<batch>` (the same exit codes). The pull request check runs the base commit's verifier on every touched science batch folder.

## Workflow of a change

Propose the change and obtain approval from @fredestante before implementation. Submit the smallest change on a branch, signed off, with verification steps in the pull request. Update the affected guidance and record accepted decisions.

## State

Private and being set up. Nothing has been published. It holds the verifier, its tests, the pull request check and the nightly stamp workflow: each night it lists the files changed on `main` since the previous manifest under `proofs/<date>/`, stamps the list with OpenTimestamps, upgrades pending proofs and opens one pull request touching only `proofs/`, which @fredestante merges. A green check on a pull request that changes `.github/` or `scripts/` proves nothing about documents or science batches. The site opens one pull request per finished document or science batch, and @fredestante merges it after the check passes. Nobody updates or pushes to a `publish/` branch, and "Require branches to be up to date before merging" stays off. No deployment.
