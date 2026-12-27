# Test recipes against phrases

For one recipe id, send its agreed phrases and the extra phrases set for it through the desk's @puddleworks/recipes match, execute the ones that match it and only read, and say per phrase whether it passed, without calling a model.

## For the user

Your builder will give you a one-line command to run it. It asks for the values below.

| What to enter | Kind | Default |
|---|---|---|
| The id of the recipe to check, as its puddlerouterRecipe tag gives it (letters, digits, dots, hyphens and underscores). | string | required |

**You get:** One record per run: the recipe id, the @puddleworks/recipes version and recipe index it ran against, and per phrase whether it should match, the recipe it matched (or none), the captured pieces, whether it was executed (or why not: the recipe writes), the answer (answered, empty with the recipe's empty answer, or failed) and pass or fail; then the totals. Shown as one line per phrase and a totals line. An id no recipe has gives "No recipe with that id."

## For the builder

Built by puddleworks-factory from the app spec `recipe-check`. The check itself is in `extensions/models/_lib/check.ts`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/6fbbfe2a-6618-423a-b562-e460657eb69f), version 4, hash `c39cb3c3a67b9b0fcf868ec77887d73d4973556bb7f995d7ba57630631358496`.

Version 3 renamed the example recipe capture-latest to capture-last-requests,
and version 4 says the phrases run in "the Desk checkout (a setting)" rather
than naming a local path. Nothing else about the check changed. The agreed
copy is
`spec/requests/6fbbfe2a-6618-423a-b562-e460657eb69f/outcome-spec.v4.json`, and
a test recomputes its hash. See
[ADR 0002](docs/adr/0002-build-from-request-97-version-4.md).

- Extension: `@puddleworks/recipe-check` in `extensions/models/recipe_check.ts`
- Entry point: workflow `@puddleworks/recipe-check` in
  `workflows/workflow-recipe-check.yaml`
- Delivery method: `packaged_script`

- Recipe: `recipe-check` in `workflows/workflow-recipe-check-recipe.yaml`
  ("check recipe ID", "test the recipe ID")

### Set it up in the desk

recipe-check must run in the desk: the swamp repo the router runs in, where
`@puddleworks/recipes` is installed. It refuses to run anywhere else, because
it checks the recipes that repo has. In your Desk checkout (`path/to/your-desk`
below; use your own folder), create two model instances:

```bash
cd path/to/your-desk
swamp model create @puddleworks/recipe-check recipe-check-model \
  --global-arg deskDir=path/to/your-desk \
  --global-arg phrasesFile=recipe-check-phrases.yaml
swamp model create @puddleworks/recipes recipe-check-recipes
```

`recipe-check-recipes` is the recipes engine this check matches and runs
phrases with. It keeps its own recipe index, so a check never changes the
index the router uses. The check syncs it when it has none or another
recipes index in the desk is newer; the heading says when it was synced.

A relative `phrasesFile` is read in the desk; `~` is your home folder.

### The phrases file

Extra phrases per recipe id, beside the agreed phrases the recipe's request has.
The check reads those agreed phrases from the outcome spec Capture saves when
the request is agreed, and from nothing else Capture stores under the same name.
A missing file, or a recipe it doesn't name, means no extra phrases.

```yaml
capture-last-requests:
  match:            # should reach capture-last-requests
    - last 5 requests in capture
  noMatch:          # should not reach it
    - what's the latest commit
```

### Run it

Ask the router "check recipe capture-last-requests", or run it by hand:

```bash
cd path/to/your-desk
swamp workflow run @puddleworks/recipe-check --input recipe=capture-last-requests
```

Each phrase gives one line, failures first, then the totals. A phrase is
matched; a match to the recipe is executed in shadow mode, so a recipe that
would ask first doesn't run, and only a recipe that reads is executed. A
request phrase that reaches another recipe written for the same request is
shown as belonging to it and not counted. At most 40 phrases are checked.

Every run, through the router or by hand, starts no execute after 6 seconds
and no phrase after 10, because the router gives a whole turn 15 seconds;
the summary says how many phrases that left out. In the desk a phrase takes
about half a second, matched and executed, so about 18 fit.

A check that has to sync its index first takes about 20 seconds more, which
is longer than the router waits: the first check after the recipes change is
best run by hand. Later checks reuse the index.

### Test it

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/recipe_check.ts
$DENO test --allow-read --allow-run extensions/models/
```

The tests need `--allow-run` because `extensions/models/ci_test.ts` runs CI's
registry check with a stand-in `curl` (`testdata/path-curl/curl`); no test
reads the network.

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both. Before the dry
run, CI asks the registry for the extension's latest published version, with
a 30-second limit (`.github/scripts/published-check.sh`):

- a 200 whose latest version is exactly the manifest version skips the dry
  run with an "already published" notice, since the dry run would only refuse
  that version;
- a 404, or a 200 with a different or missing version, runs the dry run, and a
  failed dry run still fails CI;
- any other answer, or no answer, fails CI.

See
[ADR 0001](docs/adr/0001-skip-the-publish-dry-run-for-a-published-version.md).
