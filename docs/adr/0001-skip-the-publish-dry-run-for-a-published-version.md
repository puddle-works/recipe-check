# 0001. CI skips the publish dry run for a version that is already published

## Status

Accepted (manager's CI-FIX for recipe-check; no version bump).

This is the first ADR in this repository. Earlier decisions, such as what the
check runs and how it reports each phrase, are described in the README and the
spec but are not yet recorded as ADRs; recording them is a follow-up.

## Context

CI's publish job runs a publish dry run on every push to main. The dry run
refuses a version the registry already has. Version 2026.12.08.1 is published,
so CI on main (on 5195041 and on 61a94e5) passed its tests and then failed with
"Version 2026.12.08.1 already exists", and every run would keep failing until
the next version bump. puddle-works/verified-install and
@puddleworks/adr-coverage met the same problem and added a registry check before
their dry runs; this repository uses the same check.

## Decision

A `published` job runs `.github/scripts/published-check.sh` before the publish
job. The script reads the name and version from manifest.yaml and asks the swamp
registry (`https://swamp-club.com/api/v1/extensions/<name>/latest`) for the
extension's latest version, with a 30-second limit and no credentials. Only a
200 answer whose latest version is exactly the manifest's version sets
`already=true`, and only then is the publish job skipped. A 404, or a 200 with
another or no version, sets `already=false` and the publish job runs as before.
Any other answer, a body that is not JSON, or no answer fails the `published`
job, so CI fails rather than skipping on a guess. The `published` job runs on
every event, with no condition of its own, since skipping it would skip publish
too. The publish job itself is unchanged apart from waiting for the check and
the `--allow-run` in its `tests` (below), so a failed dry run still fails CI.

The extension tests now run with `--allow-run` (in CI's test job, in the publish
job's `tests`, and in `make test`), because the check's tests run the script.

## Consequences

- Main stays green after a release until the next change, without a bump just to
  quiet CI.
- A new version is still dry-run on every push, and its failures still show.
- CI now depends on the registry answering; when it doesn't, CI fails and has to
  be rerun.
- recipe-check was private when this was decided, and the check asks without
  credentials. On 27 Dec 2026, `/latest` for @puddleworks/recipe-check answered
  HTTP 200 without credentials, with `latestVersion` 2026.12.08.1, and CI run
  52095009405 on main then skipped the publish dry run. If the registry ever
  answers 404 instead, CI runs the dry run and fails on the published version
  again; if it answers 401 or 403, the `published` job fails. Neither skips
  publish by mistake. From 2026.12.27.1 recipe-check is public (ADR 0003); the
  check still asks without credentials, which a public extension's `/latest`
  answers.
- The script's behaviour is tested with a stand-in curl
  (extensions/models/ci_test.ts); the registry's real address and answer shape
  are taken from verified-install's check and are not tested offline.
