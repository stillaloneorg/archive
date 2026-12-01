# Still Alone · archive

This is the text archive for stillalone.org. It holds the project’s validated transcriptions of public government UAP files, their translations and the evidence needed to check each reading.

The repository is private and being set up. Nothing has been published. It contains only the repository skeleton.

## Run and check locally

There is no application to run or test suite to install. From the repository root, check that the instruction files match and that the patch passes Git’s whitespace check.

```sh
cmp CLAUDE.md AGENTS.md
git -C "$PWD" diff --check
```

## Deploy

This repository has no deployment. Only `stillaloneorg/site` deploys.

## Where to change what

Use one folder per country in this single archive. Group documents by the holder’s collection and file references. Keep the validated text, translation, tags, both raw readings and the audit together. Record scan addresses, fingerprints and page order in `file.yaml`. Scans live in object storage.

For changes to the skeleton, edit contribution rules in `CONTRIBUTING.md`, agent instructions in both `CLAUDE.md` and `AGENTS.md`, and decision records in `docs/decisions.md`. The content terms and attribution form are in `LICENSE-CONTENT.md`.
