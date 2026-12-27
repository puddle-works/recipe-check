# 0002. Build from request #97's spec version 4

## Status

Accepted (manager's Y710 a, Y721 a and Y730 a, 27 Dec 2026). Version
2026.12.27.1.

## Context

recipe-check was built from request #97's spec version 1. The recipe that
version used as its first example, capture-latest, was later renamed
capture-last-requests. Version 3 of the spec changed that name in acceptance
criterion AC1, in the first recipe example's phrase and answer, and in the
desired outcome. Version 4 (specHash
`c39cb3c3a67b9b0fcf868ec77887d73d4973556bb7f995d7ba57630631358496`, agreed 27
Dec 2026) also changes one scope line: phrases run through recipes match "in the
Desk checkout (a setting)" instead of naming a local path. Version 3 was never
published, so this build goes straight to version 4 and has to name it.

The check itself doesn't depend on those examples or that wording. When it runs,
it reads a recipe's example phrases from the live Capture request, and the Desk
folder is already the `deskDir` setting. But two packaged files name the spec
version:

- `spec/app-spec.json` records the version, the hash and the examples, and the
  tests check that the recipe's pattern matches those examples.
- The router recipe's tag in `workflows/workflow-recipe-check-recipe.yaml` gives
  `source.version`. A test checks that it equals the app spec's, and the check
  compares it with the live request's version to warn about a recipe written for
  an older version.

## Decision

- Commit the agreed version 4 specification object, byte for byte as agreed, at
  `spec/requests/6fbbfe2a-6618-423a-b562-e460657eb69f/outcome-spec.v4.json`. The
  version 1 copy stays beside it as the record of the first build.
- A test recomputes the copy's canonical hash (keys sorted at every depth, no
  whitespace, SHA-256) and compares it with the agreed hash written in the test.
  A second test checks that `spec/app-spec.json` names version 4, that hash, and
  the copy's recipe examples, empty answer and pieces.
- Change the router tag's `source.version` from 1 to 4, and keep the test that
  it equals the app spec's source. Nothing else in the tag changes.
- Take the home path out of the `deskDir` setting's description, which said
  where the Desk was on one machine. The model, the packaged app definition,
  `spec/app-spec.json` and CLAUDE.md now describe it as "The folder of the Desk
  checkout", and the README's setup and run commands use `path/to/your-desk`. A
  test fails if a packaged file (`manifest.yaml`, its additional files, models
  and their library code, and workflows) names a home folder path: `~/` followed
  by a name, `$HOME/` or `${HOME}/` (or with a backslash), `%USERPROFILE%`,
  `$env:USERPROFILE`, `C:\Users\` (any drive, either case, or with escaped
  backslashes), `/Users/<name>`, `/home/<name>` or `/root/`. The tilde-expansion
  code's bare `~/` doesn't count.
- Give the package its own version label, 2026.12.27.1, in `manifest.yaml` only.
  The model's own version in `extensions/models/recipe_check.ts` stays
  2026.12.08.1, since its inputs and record shape don't change (only a setting's
  description text does), so instances need no migration. The model declares one
  upgrade entry for 2026.12.08.1 that changes nothing (ADR 0004).

## Consequences

- recipe-check's own recipe now says it was written for version 4. The check's
  older-version warning compares this with a `version` field in the live
  request's specification; the version 4 object has no such field, so the
  warning depends on what Capture stores beside it.
- The README and CLAUDE.md name version 4, and the README's phrases-file and run
  examples use capture-last-requests.
- A later spec version needs the same three changes: a new copy, the app spec
  and the tag, or the tests fail.
