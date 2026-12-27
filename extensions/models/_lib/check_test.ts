/**
 * Tests for the check itself, against a fake desk: fake runModel,
 * readModelData, queryData, files and clock.
 *
 * @module
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import {
  type Check,
  checkRecipe,
  type DataRecord,
  type Ports,
  RECIPES_DEF,
  type RunResult,
} from "./check.ts";

const DESK = "/desk";
const SETTINGS = { deskDir: DESK, phrasesFile: "/desk/phrases.yaml" };
const REQ_A = "6fbbfe2a-6618-423a-b562-e460657eb69f";
const REQ_B = "de60361e-01c4-4311-b62b-9bad20a660be";
const url = (id: string) => `http://127.0.0.1:3002/requests/${id}`;
const RECENT = "2026-12-09T12:00:00.000Z";

interface PackRecipe {
  id: string;
  extension?: string;
  empty?: string;
  source?: { url: string; version?: number };
}

interface MatchFake {
  recipeId: string;
  captures?: string[];
  effects?: "read" | "write";
}

interface ResultFake {
  action: string;
  ok: boolean;
  text: string;
  error: string;
}

interface Desk {
  /** The recipe-check-recipes index; null for none. */
  index?: { recipes: PackRecipe[]; syncedAt: string } | null;
  /** The newest other recipes behaviour's index time. */
  otherIndexAt?: string;
  /** What sync writes; failing makes it fail. */
  syncTo?: { recipes: PackRecipe[]; syncedAt: string };
  syncFails?: string;
  /** puddlerouter.yaml text. */
  routerYaml?: string;
  /** Outcome specs by request id, as Capture's outcomeSpec records. */
  specs?: Record<string, { version: number; phrases: string[] }>;
  /**
   * Records another spec of Capture's model type writes under the same
   * outcome-spec-<id> name, by request id. The store lists them first.
   */
  otherSpecs?: Record<
    string,
    { specName: string; version: number; phrases: string[] }
  >;
  /** The phrases file text; undefined for missing. */
  phrasesFile?: string;
  /** Phrase to what it matches; a phrase not listed matches nothing. */
  matches?: Record<string, MatchFake>;
  /** Recipe id to its execute result; default ran with "an answer". */
  results?: Record<string, ResultFake>;
  /** Milliseconds each runModel call takes on the fake clock. */
  callMs?: number;
  repoDir?: string;
  recipesManifest?: string;
}

function packRecipe(r: PackRecipe) {
  return {
    pack: "@puddleworks/pack",
    recipe: { extension: "@puddleworks/pack", ...r },
  };
}

function fakeDesk(desk: Desk) {
  let clock = 0;
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const queries: string[] = [];
  const recipesOf = (i: { recipes: PackRecipe[]; syncedAt: string }) => ({
    recipes: i.recipes.map(packRecipe),
    packs: [],
    errors: [],
    effects: {},
    syncedAt: i.syncedAt,
  });
  let index = desk.index ? recipesOf(desk.index) : null;
  const sourceOf = (id: string) => {
    const all = [
      ...(desk.index?.recipes ?? []),
      ...(desk.syncTo?.recipes ?? []),
    ];
    return all.find((r) => r.id === id)?.source;
  };
  const files: Record<string, string | undefined> = {
    [`${DESK}/puddlerouter.yaml`]: desk.routerYaml,
    [SETTINGS.phrasesFile]: desk.phrasesFile,
    [`${DESK}/.swamp/pulled-extensions/@puddleworks/recipes/manifest.yaml`]:
      desk.recipesManifest ??
        "name: '@puddleworks/recipes'\nversion: 2026.11.27.1\n",
  };
  const ports: Ports = {
    repoDir: desk.repoDir ?? DESK,
    home: "/srv/me",
    now: () => clock,
    realPath: (p) => Promise.resolve(p.replace(/\/$/, "")),
    readFile: (p) => Promise.resolve(files[p] ?? null),
    runModel: (call): Promise<RunResult> => {
      calls.push({ method: call.method, args: call.arguments });
      clock += desk.callMs ?? 0;
      if (call.definition !== RECIPES_DEF) {
        return Promise.resolve({
          ok: false,
          error: { message: "wrong behaviour" },
        });
      }
      if (call.method === "sync") {
        if (desk.syncFails) {
          return Promise.resolve({
            ok: false,
            error: { message: desk.syncFails },
          });
        }
        index = recipesOf(desk.syncTo ?? { recipes: [], syncedAt: RECENT });
        return Promise.resolve({
          ok: true,
          resources: [{ specName: "recipeIndex", attributes: index }],
        });
      }
      if (call.method === "match") {
        const m = desk.matches?.[String(call.arguments.text)];
        const source = m ? sourceOf(m.recipeId) : undefined;
        return Promise.resolve({
          ok: true,
          resources: [{
            specName: "match",
            attributes: {
              matched: m !== undefined,
              recipeId: m?.recipeId ?? "",
              captures: m?.captures ?? [],
              effects: m ? m.effects ?? "read" : "",
              matchedAt: RECENT,
              ...(source ? { source } : {}),
            },
          }],
        });
      }
      if (call.method === "execute") {
        const id = String(call.arguments.recipeId);
        const r = desk.results?.[id] ??
          { action: "ran", ok: true, text: "an answer", error: "" };
        return Promise.resolve({
          ok: true,
          resources: [{
            specName: "result",
            attributes: { recipeId: id, cached: false, ranAt: RECENT, ...r },
          }],
        });
      }
      return Promise.resolve({ ok: false, error: { message: "no method" } });
    },
    readModelData: (model, spec): Promise<DataRecord[]> => {
      if (model === RECIPES_DEF && spec === "recipeIndex" && index) {
        return Promise.resolve([{ name: "recipe-index", attributes: index }]);
      }
      return Promise.resolve([]);
    },
    queryData: (predicate): Promise<DataRecord[]> => {
      queries.push(predicate);
      if (predicate.includes('specName == "recipeIndex"')) {
        const out: DataRecord[] = [];
        if (index) out.push({ name: "recipe-index", attributes: index });
        if (desk.otherIndexAt) {
          out.push({
            name: "recipe-index",
            attributes: {
              ...recipesOf({ recipes: [], syncedAt: desk.otherIndexAt }),
            },
          });
        }
        return Promise.resolve(out);
      }
      const spec = /name == "outcome-spec-([^"]+)"/.exec(predicate);
      if (!spec) return Promise.resolve([]);
      const id = spec[1];
      const other = desk.otherSpecs?.[id];
      const own = desk.specs?.[id];
      const stored = [
        ...(other ? [other] : []),
        ...(own ? [{ specName: "outcomeSpec", ...own }] : []),
      ];
      // Like the store, a specName clause keeps only that spec's records.
      const only = /specName == "([^"]+)"/.exec(predicate)?.[1];
      return Promise.resolve(
        stored.filter((r) => only === undefined || r.specName === only).map((
          r,
        ) => ({
          name: `outcome-spec-${id}`,
          attributes: {
            specification: {
              version: r.version,
              recipe: {
                examples: r.phrases.map((phrase) => ({ phrase, answer: "x" })),
              },
            },
          },
        })),
      );
    },
  };
  return { ports, calls, queries };
}

const run = (recipe: string, desk: Desk) => {
  const f = fakeDesk(desk);
  return checkRecipe(recipe, SETTINGS, f.ports).then((check) => ({
    check,
    ...f,
  }));
};

const byPhrase = (c: Check, phrase: string) => {
  const p = c.items.find((i) => i.phrase === phrase);
  assert(p, `no item for ${phrase}`);
  return p;
};

/** The usual desk: stale-repos from request A, with two examples. */
const BASE: Desk = {
  index: {
    recipes: [{
      id: "stale-repos",
      empty: "Nothing is stale.",
      source: { url: url(REQ_A), version: 1 },
    }],
    syncedAt: RECENT,
  },
  specs: {
    [REQ_A]: {
      version: 1,
      phrases: ["which repos are stale", "stale repos 30"],
    },
  },
  phrasesFile: "stale-repos:\n  match: [list stale repos]\n",
  matches: {
    "which repos are stale": {
      recipeId: "stale-repos",
      captures: ["recently"],
    },
    "stale repos 30": { recipeId: "stale-repos", captures: ["30"] },
    "list stale repos": { recipeId: "stale-repos", captures: ["recently"] },
  },
};

Deno.test("AC1: every phrase is matched, executed and named with captures and answer", async () => {
  const { check, calls } = await run("stale-repos", BASE);
  assertEquals(check.found, true);
  assertEquals(check.items.map((i) => [i.phrase, i.from, i.status]), [
    ["which repos are stale", "request", "passed"],
    ["stale repos 30", "request", "passed"],
    ["list stale repos", "file", "passed"],
  ]);
  assertEquals(calls.filter((c) => c.method === "match").length, 3);
  assertEquals(calls.filter((c) => c.method === "execute").length, 3);
  const second = byPhrase(check, "stale repos 30");
  assertEquals(second.matched, "stale-repos");
  assertEquals(second.captures, ["30"]);
  assertEquals(second.answer, "answered");
  assert(
    check.lines.some((l) =>
      l.text.includes("stale repos 30") && l.text.includes("stale-repos") &&
      l.text.includes("30") && l.text.includes("answered")
    ),
  );
  assertEquals(check.totals, {
    passed: 3,
    failed: 0,
    siblings: 0,
    skipped: 0,
    total: 3,
  });
  assertEquals(check.recipesVersion, "2026.11.27.1");
  assert(check.summary.startsWith("3 passed, 0 failed"));
});

Deno.test("execute is called in shadow mode on the desk with the captures", async () => {
  const { calls } = await run("stale-repos", BASE);
  const ex = calls.find((c) => c.method === "execute")!;
  assertEquals(ex.args, {
    recipeId: "stale-repos",
    captures: ["recently"],
    repoDir: DESK,
    mode: "shadow",
    sessionId: "recipe-check",
  });
  assertEquals(calls.find((c) => c.method === "match")!.args, {
    text: "which repos are stale",
    repoDir: DESK,
  });
});

Deno.test("AC2: a noMatch phrase that matches the recipe fails; others pass; none executed", async () => {
  const { check, calls } = await run("stale-repos", {
    ...BASE,
    specs: {},
    phrasesFile:
      "stale-repos:\n  noMatch: [stale repos please, git status, hello there]\n",
    matches: {
      "stale repos please": { recipeId: "stale-repos" },
      "git status": { recipeId: "git-status" },
    },
  });
  assertEquals(check.items.map((i) => [i.phrase, i.expect, i.status]), [
    ["stale repos please", "noMatch", "failed"],
    ["git status", "noMatch", "passed"],
    ["hello there", "noMatch", "passed"],
  ]);
  assertEquals(calls.filter((c) => c.method === "execute").length, 0);
  assert(check.lines[0].text.includes("stale repos please"));
  assert(check.lines[0].text.startsWith("FAIL"));
});

Deno.test("AC3: a match phrase that matches another recipe or none fails, naming it", async () => {
  const { check } = await run("stale-repos", {
    ...BASE,
    index: {
      recipes: [...BASE.index!.recipes, { id: "github-open-prs" }],
      syncedAt: RECENT,
    },
    matches: { "which repos are stale": { recipeId: "github-open-prs" } },
  });
  const other = byPhrase(check, "which repos are stale");
  assertEquals([other.status, other.matched], ["failed", "github-open-prs"]);
  const none = byPhrase(check, "stale repos 30");
  assertEquals([none.status, none.matched], ["failed", null]);
  assert(check.lines.some((l) => l.text.includes("matched github-open-prs")));
  assert(check.lines.some((l) => l.text.includes("matched no recipe")));
  assertEquals(check.totals.failed, 3);
});

Deno.test("AC4: an unknown id is not found, has no lines and runs no match", async () => {
  const { check, calls } = await run("no-such-recipe", BASE);
  assertEquals(check.found, false);
  assertEquals(check.lines, []);
  assertEquals(check.items, []);
  assertEquals(calls.filter((c) => c.method === "match").length, 0);
});

Deno.test("AC5: a write recipe is never executed and says why; so is this check's own recipe", async () => {
  const { check, calls } = await run("stale-repos", {
    ...BASE,
    matches: {
      "which repos are stale": { recipeId: "stale-repos", effects: "write" },
    },
    specs: { [REQ_A]: { version: 1, phrases: ["which repos are stale"] } },
    phrasesFile: undefined,
  });
  assertEquals(calls.filter((c) => c.method === "execute").length, 0);
  const p = byPhrase(check, "which repos are stale");
  assertEquals([p.status, p.executed, p.notExecuted], [
    "passed",
    false,
    "the recipe writes",
  ]);
  assert(check.lines[0].text.includes("not executed: the recipe writes"));

  const own = await run("recipe-check", {
    index: {
      recipes: [{ id: "recipe-check", extension: "@puddleworks/recipe-check" }],
      syncedAt: RECENT,
    },
    phrasesFile: "recipe-check:\n  match: [check recipe x]\n",
    matches: {
      "check recipe x": { recipeId: "recipe-check", captures: ["x"] },
    },
  });
  assertEquals(own.calls.filter((c) => c.method === "execute").length, 0);
  assertEquals(own.check.items[0].notExecuted, "this check's own recipe");
  assertEquals(own.check.items[0].status, "passed");
});

Deno.test("sync rule: no index syncs, an older one syncs, an equal or newer one does not", async () => {
  const none = await run("stale-repos", {
    ...BASE,
    index: null,
    syncTo: BASE.index!,
  });
  assertEquals(none.calls[0], { method: "sync", args: { repoDir: DESK } });
  assertEquals(none.check.index, { syncedAt: RECENT, synced: true });
  assertEquals(none.check.found, true);

  const older = await run("stale-repos", {
    ...BASE,
    otherIndexAt: "2026-12-09T13:00:00.000Z",
    syncTo: { ...BASE.index!, syncedAt: "2026-12-09T13:00:01.000Z" },
  });
  assertEquals(older.calls[0].method, "sync");
  assertEquals(older.check.index.synced, true);

  const same = await run("stale-repos", { ...BASE, otherIndexAt: RECENT });
  assertEquals(same.calls.filter((c) => c.method === "sync").length, 0);
  assertEquals(same.check.index, { syncedAt: RECENT, synced: false });
});

Deno.test("a failed sync with no index gives a not-checked result naming the reason", async () => {
  const { check, calls } = await run("stale-repos", {
    ...BASE,
    index: null,
    syncFails: "registry search failed",
  });
  assertEquals(calls.filter((c) => c.method === "match").length, 0);
  assert(check.error.includes("registry search failed"));
  assert(check.error.includes(RECIPES_DEF));
  assertEquals(check.lines.length, 1);
  assert(check.lines[0].text.includes("registry search failed"));
});

Deno.test("a failed sync with an old index uses it and says so in the heading", async () => {
  const { check } = await run("stale-repos", {
    ...BASE,
    otherIndexAt: "2026-12-09T13:00:00.000Z",
    syncFails: "registry search failed",
  });
  assertEquals(check.found, true);
  assertEquals(check.index, { syncedAt: RECENT, synced: false });
  assert(check.heading.includes("could not sync"));
  assertEquals(check.totals.passed, 3);
});

Deno.test("the recipe is found in puddlerouter.yaml first, then packs, then built-ins", async () => {
  const local = "recipes:\n  - id: stale-repos\n    extension: '@me/local'\n" +
    "    empty: Local empty.\n";
  const { check } = await run("stale-repos", {
    ...BASE,
    routerYaml: local,
    specs: {},
    phrasesFile: "stale-repos:\n  match: [list stale repos]\n",
    results: {
      "stale-repos": {
        action: "ran",
        ok: true,
        text: "Local empty.",
        error: "",
      },
    },
  });
  // The local recipe has no source, so only the file phrase is checked, and
  // its own empty answer is the one compared.
  assertEquals(check.items.map((i) => [i.phrase, i.answer]), [[
    "list stale repos",
    "empty",
  ]]);

  const builtIn = await run("git-status", { ...BASE, phrasesFile: undefined });
  assertEquals(builtIn.check.found, true);
  assertEquals(builtIn.check.items, []);
  assertEquals(builtIn.check.lines.length, 1);
  assert(builtIn.check.lines[0].text.includes("No phrases"));
});

Deno.test("phrases: request examples by source, file extras, missing file, duplicates", async () => {
  const { check, queries } = await run("stale-repos", {
    ...BASE,
    phrasesFile:
      "stale-repos:\n  match: [Which repos are stale, list stale repos]\n" +
      "  noMatch: [list stale repos, show my calendar]\nother: {match: [x]}\n",
  });
  assert(
    queries.some((q) =>
      q ===
        `modelType == "@puddleworks/capture/requests" && specName == "outcomeSpec" && name == "outcome-spec-${REQ_A}"`
    ),
  );
  assertEquals(check.items.map((i) => [i.phrase, i.expect, i.from]), [
    ["which repos are stale", "match", "request"],
    ["stale repos 30", "match", "request"],
    ["list stale repos", "match", "file"],
    ["show my calendar", "noMatch", "file"],
  ]);

  const missing = await run("stale-repos", { ...BASE, phrasesFile: undefined });
  assertEquals(missing.check.items.length, 2);
});

Deno.test("request phrases come only from Capture's outcomeSpec record, not another spec's record of the same name", async () => {
  const { check } = await run("stale-repos", {
    ...BASE,
    otherSpecs: {
      [REQ_A]: {
        specName: "outcomeSpecMarkdown",
        version: 9,
        phrases: ["show my calendar"],
      },
    },
    phrasesFile: undefined,
  });
  assertEquals(check.items.map((i) => [i.phrase, i.from]), [
    ["which repos are stale", "request"],
    ["stale repos 30", "request"],
  ]);
});

Deno.test("a phrases file that does not parse fails the run naming the file", async () => {
  const f = fakeDesk({ ...BASE, phrasesFile: "stale-repos: [unclosed\n" });
  await assertRejects(
    () => checkRecipe("stale-repos", SETTINGS, f.ports),
    Error,
    SETTINGS.phrasesFile,
  );
  const g = fakeDesk({ ...BASE, phrasesFile: "stale-repos:\n  match: 3\n" });
  await assertRejects(
    () => checkRecipe("stale-repos", SETTINGS, g.ports),
    Error,
    SETTINGS.phrasesFile,
  );
});

Deno.test("a source that is not a request id is treated as no source", async () => {
  const { check, queries } = await run("stale-repos", {
    ...BASE,
    index: {
      recipes: [{
        id: "stale-repos",
        source: { url: 'https://x/requests/a" || true' },
      }],
      syncedAt: RECENT,
    },
    phrasesFile: undefined,
  });
  assertEquals(queries.filter((q) => q.includes("outcome-spec")), []);
  assertEquals(check.items, []);
});

Deno.test("execute outcomes: ok false and refused fail with their text; empty text is empty", async () => {
  const one = (result: ResultFake) =>
    run("stale-repos", {
      ...BASE,
      specs: { [REQ_A]: { version: 1, phrases: ["which repos are stale"] } },
      phrasesFile: undefined,
      results: { "stale-repos": result },
    }).then((r) => r.check.items[0]);
  const failed = await one({
    action: "none",
    ok: false,
    text: "",
    error: "swamp exited 1",
  });
  assertEquals([failed.status, failed.answer, failed.error], [
    "failed",
    "failed",
    "swamp exited 1",
  ]);
  const refused = await one({
    action: "refused",
    ok: true,
    text: "Set requester first.",
    error: "",
  });
  assertEquals([refused.status, refused.answer], ["failed", "failed"]);
  assert(refused.error.includes("Set requester first."));
  const empty = await one({
    action: "ran",
    ok: true,
    text: "Nothing is stale.",
    error: "",
  });
  assertEquals([empty.status, empty.answer], ["passed", "empty"]);
});

Deno.test("deskDir must be the repo the run is in", async () => {
  const f = fakeDesk({ ...BASE, repoDir: "/elsewhere" });
  await assertRejects(
    () => checkRecipe("stale-repos", SETTINGS, f.ports),
    Error,
    "must run in the desk",
  );
});

Deno.test("~ in the settings is the home folder; a relative phrases file is in the desk", async () => {
  const f = fakeDesk({ ...BASE, repoDir: "/srv/me/desk" });
  const seen: string[] = [];
  const read = f.ports.readFile;
  f.ports.readFile = (p) => {
    seen.push(p);
    return read(p);
  };
  await checkRecipe("stale-repos", {
    deskDir: "~/desk",
    phrasesFile: "phrases.yaml",
  }, f.ports)
    .catch(() => {});
  assert(seen.includes("/srv/me/desk/phrases.yaml"), seen.join(", "));
  assert(seen.includes("/srv/me/desk/puddlerouter.yaml"), seen.join(", "));
});

Deno.test("siblings: a request phrase of a sibling recipe belongs to it; a file phrase still fails", async () => {
  const { check } = await run("capture-latest-draft-requests", {
    index: {
      recipes: ["agreed", "draft"].map((s) => ({
        id: `capture-latest-${s}-requests`,
        source: { url: url(REQ_B), version: 2 },
      })),
      syncedAt: RECENT,
    },
    specs: {
      [REQ_B]: {
        version: 2,
        phrases: ["latest agreed requests", "latest draft requests"],
      },
    },
    phrasesFile:
      "capture-latest-draft-requests:\n  match: [agreed ones please]\n",
    matches: {
      "latest agreed requests": { recipeId: "capture-latest-agreed-requests" },
      "latest draft requests": { recipeId: "capture-latest-draft-requests" },
      "agreed ones please": { recipeId: "capture-latest-agreed-requests" },
    },
  });
  assertEquals(check.items.map((i) => [i.phrase, i.status]), [
    ["latest agreed requests", "sibling"],
    ["latest draft requests", "passed"],
    ["agreed ones please", "failed"],
  ]);
  assertEquals(check.totals, {
    passed: 1,
    failed: 1,
    siblings: 1,
    skipped: 0,
    total: 3,
  });
  assert(
    check.lines.some((l) =>
      l.text.includes("belongs to capture-latest-agreed-requests")
    ),
  );
});

Deno.test("when no should-match phrase reached the recipe, heading and summary say so", async () => {
  const { check } = await run("capture-latest-draft-requests", {
    index: {
      recipes: ["agreed", "draft"].map((s) => ({
        id: `capture-latest-${s}-requests`,
        source: { url: url(REQ_B), version: 2 },
      })),
      syncedAt: RECENT,
    },
    specs: { [REQ_B]: { version: 2, phrases: ["latest agreed requests"] } },
    matches: {
      "latest agreed requests": { recipeId: "capture-latest-agreed-requests" },
    },
  });
  assertEquals(check.totals.failed, 0);
  assert(
    check.heading.includes("no phrase reached capture-latest-draft-requests"),
    check.heading,
  );
  assert(
    check.summary.includes("no phrase reached capture-latest-draft-requests"),
    check.summary,
  );
});

Deno.test("time budget: no execute after 6 s, no phrase after 10 s; named in the summary", async () => {
  const phrases = ["p1", "p2", "p3", "p4", "p5"];
  const { check, calls } = await run("stale-repos", {
    ...BASE,
    specs: { [REQ_A]: { version: 1, phrases } },
    phrasesFile: undefined,
    matches: Object.fromEntries(
      phrases.map((p) => [p, { recipeId: "stale-repos" }]),
    ),
    callMs: 2000,
  });
  // p1: match 0-2 s, execute 2-4 s. p2: match 4-6 s, then past 6 s, no execute.
  // p3: match 6-8 s. p4: match 8-10 s. p5: at 10 s, not run.
  assertEquals(check.items.map((i) => [i.phrase, i.status, i.notExecuted]), [
    ["p1", "passed", null],
    ["p2", "notExecuted", "time limit"],
    ["p3", "notExecuted", "time limit"],
    ["p4", "notExecuted", "time limit"],
    ["p5", "notRun", "time limit"],
  ]);
  assertEquals(calls.filter((c) => c.method === "match").length, 4);
  assertEquals(calls.filter((c) => c.method === "execute").length, 1);
  assertEquals(check.totals, {
    passed: 1,
    failed: 0,
    siblings: 0,
    skipped: 4,
    total: 5,
  });
  assert(check.summary.includes("3 not executed: time limit"), check.summary);
  assert(check.summary.includes("1 not run: time limit"), check.summary);
  assert(check.summary.includes("every run stops at 10 s"), check.summary);
  assert(!check.summary.includes("by hand"), check.summary);
  assert(check.items.every((i) => typeof i.ms === "number"));
});

Deno.test("at most 40 phrases; failures come first and the summary names the first three", async () => {
  const phrases = Array.from({ length: 41 }, (_, i) => `phrase ${i + 1}`);
  const { check, calls } = await run("stale-repos", {
    ...BASE,
    specs: { [REQ_A]: { version: 1, phrases } },
    phrasesFile: undefined,
    matches: Object.fromEntries(
      phrases.filter((p) =>
        !["phrase 25", "phrase 30", "phrase 31", "phrase 32"].includes(p)
      )
        .map((p) => [p, { recipeId: "stale-repos" }]),
    ),
  });
  assertEquals(calls.filter((c) => c.method === "match").length, 40);
  const last = byPhrase(check, "phrase 41");
  assertEquals([last.status, last.notExecuted], ["notRun", "more than 40"]);
  assertEquals(check.totals, {
    passed: 36,
    failed: 4,
    siblings: 0,
    skipped: 1,
    total: 41,
  });
  assert(check.lines.slice(0, 4).every((l) => l.text.startsWith("FAIL")));
  assert(check.lines[0].text.includes("phrase 25"));
  assert(
    check.summary.includes('"phrase 25", "phrase 30", "phrase 31" and 1 more'),
    check.summary,
  );
  assert(check.summary.includes("1 not run: more than 40"), check.summary);
});

Deno.test("an older recipe source version than the request's is named", async () => {
  const { check } = await run("stale-repos", {
    ...BASE,
    specs: { [REQ_A]: { version: 3, phrases: ["which repos are stale"] } },
  });
  assertEquals(
    check.sourceVersion,
    "recipe written for version 1, request now at version 3",
  );
  assert(
    check.heading.includes(
      "recipe written for version 1, request now at version 3",
    ),
  );
});

Deno.test("the id is looked up in lower case", async () => {
  const { check } = await run("Stale-Repos", BASE);
  assertEquals([check.recipe, check.found], ["stale-repos", true]);
});

Deno.test("the recipes version is unknown without the pulled manifest", async () => {
  const f = fakeDesk(BASE);
  const read = f.ports.readFile;
  f.ports.readFile = (p) =>
    p.endsWith("manifest.yaml") ? Promise.resolve(null) : read(p);
  const check = await checkRecipe("stale-repos", SETTINGS, f.ports);
  assertEquals(check.recipesVersion, "unknown");
});
