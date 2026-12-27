# 0003. Publish recipe-check publicly

## Status

Accepted (manager's Y761 a, 27 Dec 2026). Version 2026.12.27.1.

## Context

`manifest.yaml` has said `visibility: private` since the generated skeleton
(commit e34a946). Nobody chose private for a reason: it was the skeleton's
default, and no ADR, issue or review gives one.

The standing rule for puddle-works extensions is to publish them publicly unless
there is a reason to keep one private. recipe-check reads a recipe's phrases
from Capture, runs the ones that only read, and reports pass or fail per phrase.
It packages no credentials, owner details or client data, so no reason to keep
it private applies.

The publish workflow takes the visibility as an input, and CI checks that it
equals the manifest's, so the two have to change together.

## Decision

- Set `visibility: public` in `manifest.yaml`, starting with version
  2026.12.27.1.
- Set the CI publish job's `visibility:` input to `public` to match, and make
  the dry run command in `CLAUDE.md` say `VISIBILITY=public`.
- Leave version 2026.12.08.1 as it was published: private. This decision doesn't
  change it.
- Leave the GitHub repository's visibility as it is. This decision covers only
  the published extension.

## Consequences

- Once 2026.12.27.1 is published, anyone can find and install
  @puddleworks/recipe-check from the registry without being a member of
  puddle-works. Before, only members could.
- Users who already installed 2026.12.08.1 keep it; they upgrade to 2026.12.27.1
  the usual way.
- CI's check for an already-published version (ADR 0001) asks without
  credentials, which a public extension's `/latest` answers, so it still works.
- Making the extension private again later needs a new version with
  `visibility: private` in both places and an ADR that gives the reason.
