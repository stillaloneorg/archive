# Decision log

Add one entry for each decision accepted for this repository. Give the reason and link to the discussion or pull request so a reader can trace the decision to its source.

| Number | Date | Decision | Why | Who decided | Where it was decided |
| --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-03 | Each finished document is published as one folder per holder file under one folder per country (`file.yaml`, `dNNN.md`, `dNNN.en.md`, both raw readings and the audit), one pull request per document, merged by @fredestante while private. | Invariant 1: everything needed to check a document lives in Git. | @fredestante | [site `add-git-publication` design D-2 to D-4](https://github.com/stillaloneorg/site/blob/main/openspec/changes/add-git-publication/design.md) |
| 2 | 2026-12-03 | `scripts/verify.ts` runs on Node.js 24 with a byte copy of the site's comparison pinned by its SHA-256; exit codes 0, 1 and 2; the pull request check runs the base commit's verifier, so a pull request cannot change the code that judges it. The scripts are Apache 2.0. | One recipe a stranger can run, with no port of the comparison to drift (answer 203.2a). | @fredestante | [site `add-git-publication` design D-8](https://github.com/stillaloneorg/site/blob/main/openspec/changes/add-git-publication/design.md) |
| 3 | 2026-12-04 | Science batches publish under `science/<project>/<batch>/` with accepted input, checks, decisions and copied signal frames. A dependency-free verifier recomputes the decision rule and audits, using its own reviewed top-tier list; pull requests run the base verifier on touched batches. | D-9: Git holds everything needed to reproduce a finished batch check. | @fredestante | Site science design D-2 to D-4 and D-9, task 7.3; approved build request of 2026-12-04. |
