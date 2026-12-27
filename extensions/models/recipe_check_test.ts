/**
 * Tests for @puddleworks/recipe-check.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./recipe_check.ts";

/** Values for the required inputs. */
const REQUIRED = { recipe: "example" };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = { deskDir: "example", phrasesFile: "example" };

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/recipe-check");
});

Deno.test("the upgrade chain ends at the model version and leaves settings as they are", () => {
  assertEquals(model.upgrades.at(-1)?.toVersion, model.version);
  for (const u of model.upgrades) {
    assertEquals(u.upgradeAttributes({ ...SETTINGS }), SETTINGS);
  }
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), ["recipe"]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), { ...REQUIRED });
});

Deno.test("run arguments require recipe", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, recipe: undefined }).success,
    false,
  );
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["recipe", 1],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("every setting must be set", () => {
  assertEquals(GlobalArgsSchema.safeParse({}).success, false);
  assertEquals(GlobalArgsSchema.safeParse(SETTINGS).success, true);
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// ---- Tests of the behaviour, the recipe and the manifest ----

import { parse as parseYaml } from "jsr:@std/yaml@1.3.0";
import { assert } from "jsr:@std/assert@1.0.19";
import { RESULT_NAME } from "./recipe_check.ts";
import type { Check } from "./_lib/check.ts";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, ROOT));
const RECIPE_WORKFLOW = "workflows/workflow-recipe-check-recipe.yaml";
// deno-lint-ignore no-explicit-any
const workflow = () => parseYaml(read(RECIPE_WORKFLOW)) as any;
const tag = () => JSON.parse(workflow().tags.puddlerouterRecipe);
// deno-lint-ignore no-explicit-any
const appSpec = () => JSON.parse(read("spec/app-spec.json")) as any;

/** The recipe's pattern held to the whole turn, as the engine compiles it. */
const pattern = () => new RegExp(`^(?:${tag().pattern})$`, "i");
/** The engine's `word` shape for a captured input. */
const WORD = /^[\w.-]{1,64}$/;

Deno.test("the recipe's pattern matches both agreed phrases and captures the id", () => {
  for (const { phrase } of appSpec().specification.recipe.examples) {
    const m = pattern().exec(phrase);
    assert(m, phrase);
    assertEquals(m[1], phrase.split(" ").pop());
    assert(WORD.test(m[1]));
  }
});

Deno.test("the recipe's pattern leaves a trailing full stop out and allows mixed case", () => {
  assertEquals(
    pattern().exec("check recipe github-ci-status.")?.[1],
    "github-ci-status",
  );
  assertEquals(
    pattern().exec("Test the recipe stale-repos?")?.[1],
    "stale-repos",
  );
  assertEquals(
    pattern().exec("check recipe GitHub-CI-Status")?.[1],
    "GitHub-CI-Status",
  );
  assertEquals(pattern().exec("check recipe a b"), null);
  assertEquals(pattern().exec("please check recipe x"), null);
});

Deno.test("the recipe calls this model's run with the captured id, on recipe-check-model", () => {
  const wf = workflow();
  const steps = wf.jobs.flatMap((j: { steps: unknown[] }) => j.steps);
  assertEquals(steps.length, 1);
  assertEquals(steps[0].task, {
    type: "model_method",
    modelIdOrName: "recipe-check-model",
    methodName: "run",
    inputs: { recipe: "${{ inputs.recipe }}" },
  });
  const t = tag();
  assertEquals(t.id, "recipe-check");
  assertEquals(t.extension, "@puddleworks/recipe-check");
  assertEquals(t.inputs, { recipe: { capture: 1, as: "word" } });
  assertEquals(t.dataName, RESULT_NAME);
  assertEquals(t.empty, appSpec().specification.recipe.whenEmpty);
  assertEquals(t.source, {
    url: appSpec().source.url,
    version: appSpec().source.version,
  });
  assert(/^[0-9a-f-]{36}$/.test(wf.id));
  assert(wf.tags.maxReruns && wf.tags.maxWallClock);
});

/** Request #97's agreed spec, version 4, as Capture stores its hash. */
const SPEC_V4 =
  "spec/requests/6fbbfe2a-6618-423a-b562-e460657eb69f/outcome-spec.v4.json";
const SPEC_V4_HASH =
  "c39cb3c3a67b9b0fcf868ec77887d73d4973556bb7f995d7ba57630631358496";

/** Capture's canonical form: keys sorted at every depth, no whitespace. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${
      Object.keys(o).sort().map((k) =>
        `${JSON.stringify(k)}:${canonical(o[k])}`
      ).join(",")
    }}`;
  }
  return JSON.stringify(v);
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.test("the committed v4 spec copy hashes to the agreed specHash", async () => {
  assertEquals(
    await sha256(canonical(JSON.parse(read(SPEC_V4)))),
    SPEC_V4_HASH,
  );
});

Deno.test("the app spec names version 4, its hash and its recipe examples", () => {
  const v4 = JSON.parse(read(SPEC_V4));
  assertEquals(appSpec().source.version, 4);
  assertEquals(appSpec().source.specHash, SPEC_V4_HASH);
  assertEquals(appSpec().specification.recipe.examples, v4.recipe.examples);
  assertEquals(appSpec().specification.recipe.whenEmpty, v4.recipe.whenEmpty);
  assertEquals(appSpec().specification.recipe.pieces, v4.recipe.pieces);
});

Deno.test("no packaged file names a home folder path", () => {
  // deno-lint-ignore no-explicit-any
  const m = parseYaml(read("manifest.yaml")) as any;
  const lib = [...Deno.readDirSync(new URL("extensions/models/_lib/", ROOT))]
    .map((e) => e.name)
    .filter((n) => n.endsWith(".ts") && !n.endsWith("_test.ts"))
    .map((n) => `extensions/models/_lib/${n}`);
  const files = [
    "manifest.yaml",
    ...m.additionalFiles,
    ...m.models.map((f: string) => `extensions/models/${f}`),
    ...lib,
    ...m.workflows.map((f: string) => `workflows/${f}`),
  ];
  assert(files.includes("README.md"));
  // ~/x, $HOME/ or ${HOME}/ (or with \), %USERPROFILE%, $env:USERPROFILE,
  // C:\Users\ (or with escaped backslashes), /Users/<name>, /home/<name>,
  // /root/. A bare "~/" (the expansion code) and "~ is your home folder" don't
  // match.
  const home =
    /~\/[\w.-]|\$\{?HOME\}?[\/\\]|%USERPROFILE%|\$env:USERPROFILE|\b[A-Za-z]:\\{1,2}[Uu]sers\\{1,2}|\/Users\/[^\s/"'`]+|\/home\/[a-z_][\w-]*|\/root\//;
  const hits = files.flatMap((f: string) =>
    read(f).split("\n").flatMap((line, i) =>
      home.test(line) ? [`${f}:${i + 1}`] : []
    )
  );
  assertEquals(hits, []);
});

Deno.test("the manifest lists the recipe, its labels and the recipes dependency", () => {
  // deno-lint-ignore no-explicit-any
  const m = parseYaml(read("manifest.yaml")) as any;
  assert(m.workflows.includes("workflow-recipe-check-recipe.yaml"));
  assert(m.labels.includes("puddlerouter-recipe"));
  assert(m.labels.includes("effects-read"));
  assert(m.dependencies.includes("@puddleworks/recipes"));
});

/** The engine's rendering of a recipe's answer: `each`, `template`, `empty`. */
function render(
  t: { each: { path: string; line: string }; template: string; empty: string },
  attrs: Record<string, unknown>,
): string {
  const pick = (v: unknown, path: string) =>
    path.split(".").reduce<unknown>(
      (a, k) => (typeof a === "object" && a !== null
        ? (a as Record<string, unknown>)[k]
        : undefined),
      v,
    );
  const fill = (tpl: string, data: unknown) =>
    tpl.replace(/\{([\w.]+)\}/g, (_w, p) => {
      const v = pick(data, p);
      return v === undefined || v === null ? "" : String(v);
    });
  const items = pick(attrs, t.each.path);
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return t.empty;
  const lines = list.slice(0, 20).map((i) => fill(t.each.line, i))
    .concat(list.length > 20 ? [`… and ${list.length - 20} more`] : []).join(
      "\n",
    );
  return fill(t.template, { ...attrs, count: list.length, lines });
}

Deno.test("the recipe's answer shows heading, lines and summary; an unknown id gives the empty answer", () => {
  const found = {
    heading: "Recipe stale-repos (@puddleworks/recipes 2026.11.27.1):",
    lines: [{ text: 'FAIL "a": matched no recipe' }, {
      text: 'PASS "b": stale-repos, answered',
    }],
    summary: '1 passed, 1 failed: "a".',
  };
  assertEquals(
    render(tag(), found),
    'Recipe stale-repos (@puddleworks/recipes 2026.11.27.1):\nFAIL "a": matched no recipe\n' +
      'PASS "b": stale-repos, answered\n1 passed, 1 failed: "a".',
  );
  assertEquals(
    render(tag(), { heading: "", lines: [], summary: "" }),
    "No recipe with that id.",
  );
});

Deno.test("a stubbed run's plain list still makes a valid result with defaults", async () => {
  using _runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const writes: Array<{ name: string; data: Record<string, unknown> }> = [];
  await model.methods.run.execute(RunArgsSchema.parse(REQUIRED), {
    globalArgs: SETTINGS,
    writeResource: (_spec, name, data) => {
      writes.push({ name, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(writes[0].name, RESULT_NAME);
  const r = ResultSchema.parse(writes[0].data);
  assertEquals([r.found, r.items, r.lines, r.totals.total], [false, [], [], 0]);
});

Deno.test("run reaches the desk through the method's context", async () => {
  const desk = Deno.cwd();
  const calls: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  await model.methods.run.execute(
    RunArgsSchema.parse({ recipe: "git-status" }),
    {
      globalArgs: {
        deskDir: desk,
        phrasesFile: `${desk}/no-such-phrases.yaml`,
      },
      repoDir: desk,
      writeResource: (_spec, name, data) => {
        writes.push(data);
        return Promise.resolve({ name });
      },
      readModelData: (modelName, specName) => {
        calls.push(`read ${modelName} ${specName}`);
        return Promise.resolve([{
          name: "recipe-index",
          attributes: { recipes: [], syncedAt: "2026-12-09T12:00:00.000Z" },
        }]);
      },
      queryData: (predicate) => {
        calls.push(`query ${predicate}`);
        return Promise.resolve([]);
      },
      runModel: () =>
        Promise.resolve({ ok: false, error: { message: "not used" } }),
    },
  );
  assertEquals(calls[0], "read recipe-check-recipes recipeIndex");
  const r = writes[0] as unknown as Check;
  assertEquals([r.recipe, r.found, r.lines.length], ["git-status", true, 1]);
});

Deno.test("run logs the recipe id at the start and the totals at the end", async () => {
  const totals = { passed: 2, failed: 1, siblings: 0, skipped: 1, total: 4 };
  using _runStub = stub(
    behaviour,
    "run",
    () =>
      Promise.resolve(
        { recipe: "git-status", found: true, totals } as unknown as Check,
      ),
  );
  const logs: Array<[string, Record<string, unknown> | undefined]> = [];
  await model.methods.run.execute(
    RunArgsSchema.parse({ recipe: "git-status" }),
    {
      globalArgs: SETTINGS,
      writeResource: (_spec, name) => Promise.resolve({ name }),
      logger: {
        info: (message, props) => {
          logs.push([message, props]);
        },
      },
    },
  );
  assertEquals(logs.length, 2);
  assertEquals(logs[0][1], { recipe: "git-status" });
  assert(logs[0][0].includes("{recipe}"));
  assertEquals(logs[1][1], { recipe: "git-status", ...totals });
  for (const key of ["recipe", "passed", "failed", "total"]) {
    assert(logs[1][0].includes(`{${key}}`), `end line names {${key}}`);
  }
});
