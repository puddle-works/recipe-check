# 0004. Read only Capture's outcome spec, and declare the upgrade chain

## Status

Accepted (manager's Y766 a, 27 Dec 2026). Version 2026.12.27.1.

## Context

The signed-in publish check on 2026.12.27.1 raised two warnings.

- **The outcome-spec read wasn't scoped to one spec.** For a recipe whose source
  is a Capture request, the check reads the request's agreed example phrases
  with the query
  `modelType == "@puddleworks/capture/requests" && name == "outcome-spec-<id>"`
  and uses the first record it gets back. Capture's requests model writes that
  document as its `outcomeSpec` resource: `extensions/models/capture.ts` in
  puddle-works/puddleworks-capture at cc88e59 declares the `outcomeSpec`
  resource (line 927) and writes `outcome-spec-<id>` under it on agreeing (lines
  1296-1297) and on each export (lines 1585-1586 and 2130-2131). Any other spec
  of the same model type could write a record with the same name, and the check
  would then test the wrong phrases.
- **The model had no upgrades array.** Its version is 2026.12.08.1, the first
  version published. swamp wants every model to declare an upgrade chain that
  ends at its version, even if the chain does nothing, so that existing
  instances advance.

## Decision

- Add `specName == "outcomeSpec"` to the query. A test gives the stand-in store
  a second record named `outcome-spec-<id>` under another spec, listed first,
  with different phrases. The check must use only the `outcomeSpec` record's
  phrases.
- Declare one upgrade entry, `toVersion: "2026.12.08.1"`, "The first version of
  recipe-check. There is nothing to migrate.", with
  `upgradeAttributes: (old) => old`. The model's version stays 2026.12.08.1,
  because its settings and record shape don't change. A test checks that the
  last entry's `toVersion` equals the model version and that every entry leaves
  the settings as they are.

## Consequences

- If Capture ever renames its `outcomeSpec` resource, the check finds no agreed
  phrases for the request and tests only the phrases file. The query and this
  ADR then need the new name.
- The next model version needs an upgrade entry of its own, ending the chain at
  that version.
