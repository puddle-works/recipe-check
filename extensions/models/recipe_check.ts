/**
 * @puddleworks/recipe-check — Test recipes against phrases
 *
 * For one recipe id, send its agreed phrases and the extra phrases set for it through the desk's @puddleworks/recipes match, execute the ones that match it and only read, and say per phrase whether it passed, without calling a model.
 *
 * Output: One record per run: the recipe id, the @puddleworks/recipes version and recipe index it ran against, and per phrase whether it should match, the recipe it matched (or none), the captured pieces, whether it was executed (or why not: the recipe writes), the answer (answered, empty with the recipe's empty answer, or failed) and pass or fail; then the totals. Shown as one line per phrase and a totals line. An id no recipe has gives "No recipe with that id."
 *
 * Out of scope:
 * - Recording a router test in Capture (record_router_test); the results can be passed to it by hand
 * - Running phrases through the live puddlerouter hook
 * - Checking pack tags against source repos
 * - Changing any recipe
 *
 * The check itself is in `_lib/check.ts`; this file holds the model, its
 * schemas and the wiring from the method's context.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  type Check,
  checkRecipe,
  type DataRecord,
  type Ports,
  type RunResult,
} from "./_lib/check.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  deskDir: z.string().min(1).describe(
    "The folder of the Desk checkout: the swamp repo the router runs in, where @puddleworks/recipes and Capture are installed. Its puddlerouter.yaml and synced recipe packs are what is checked.",
  ),
  phrasesFile: z.string().min(1).describe(
    "A YAML file of extra phrases per recipe id: phrases that should match the recipe and phrases that should not. A missing file means no extra phrases.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  recipe: z.string().min(1).describe(
    "The id of the recipe to check, as its puddlerouterRecipe tag gives it (letters, digits, dots, hyphens and underscores).",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/**
 * One run's result. One record per run: the recipe id, the @puddleworks/recipes version and recipe index it ran against, and per phrase whether it should match, the recipe it matched (or none), the captured pieces, whether it was executed (or why not: the recipe writes), the answer (answered, empty with the recipe's empty answer, or failed) and pass or fail; then the totals. Shown as one line per phrase and a totals line. An id no recipe has gives "No recipe with that id."
 */
export const PhraseSchema = z.object({
  phrase: z.string(),
  expect: z.enum(["match", "noMatch"]),
  from: z.enum(["request", "file"]),
  matched: z.string().nullable(),
  captures: z.array(z.string()),
  executed: z.boolean(),
  notExecuted: z.string().nullable(),
  answer: z.enum(["answered", "empty", "failed"]).nullable(),
  text: z.string(),
  error: z.string(),
  ms: z.number(),
  status: z.enum(["passed", "failed", "sibling", "notExecuted", "notRun"]),
  passed: z.boolean(),
});

export const ResultSchema = z.object({
  args: RunArgsSchema,
  recipe: z.string().default(""),
  found: z.boolean().default(false),
  recipesVersion: z.string().default("unknown"),
  index: z.object({
    syncedAt: z.string().nullable(),
    synced: z.boolean(),
  }).default({ syncedAt: null, synced: false }),
  sourceVersion: z.string().default(""),
  error: z.string().default(""),
  items: z.array(PhraseSchema).default([]),
  totals: z.object({
    passed: z.number(),
    failed: z.number(),
    siblings: z.number(),
    skipped: z.number(),
    total: z.number(),
  }).default({ passed: 0, failed: 0, siblings: 0, skipped: 0, total: 0 }),
  heading: z.string().default(""),
  summary: z.string().default(""),
  lines: z.array(z.object({ text: z.string() })).default([]),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** The result's instance name, which the recipe's `dataName` reads. */
export const RESULT_NAME = "recipe-check";

/** What `run` reaches the desk through; `execute` sets it from the method's context. */
export const ports: { current: Ports | null } = { current: null };

/**
 * For one recipe id, send its agreed phrases and the extra phrases set for it through the desk's @puddleworks/recipes match, execute the ones that match it and only read, and say per phrase whether it passed, without calling a model.
 */
export function run(
  args: RunArgs,
  settings: GlobalArgs,
): Promise<Check | unknown[]> {
  if (!ports.current) {
    return Promise.reject(
      new Error("run needs the method's context: call it through the model"),
    );
  }
  return checkRecipe(args.recipe, settings, ports.current);
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

/** The part of swamp's method logger `run` uses: a message with `{placeholders}` and their values. */
interface Logger {
  info: (message: string, props?: Record<string, unknown>) => void;
}

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: Logger;
  repoDir?: string;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<DataRecord[]>;
  queryData?: (predicate: string) => Promise<unknown[]>;
  runModel?: (options: {
    definition: string;
    method: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
}

function missing(name: string): never {
  throw new Error(`this swamp gives methods no ${name}; recipe-check needs it`);
}

function home(): string {
  try {
    return Deno.env.get("HOME") ?? "";
  } catch {
    return "";
  }
}

/** The ports of a real run, from the method's context. */
export function portsFrom(context: MethodContext): Ports {
  return {
    repoDir: context.repoDir ?? missing("repoDir"),
    home: home(),
    now: () => Date.now(),
    realPath: (path) => Deno.realPath(path).catch(() => path),
    readFile: async (path) => {
      try {
        return await Deno.readTextFile(path);
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) return null;
        throw e;
      }
    },
    runModel: async (call) =>
      (await (context.runModel ?? missing("runModel"))(call)) as RunResult,
    readModelData: (modelName, specName) =>
      (context.readModelData ?? missing("readModelData"))(modelName, specName),
    queryData: async (predicate) =>
      (await (context.queryData ?? missing("queryData"))(
        predicate,
      )) as DataRecord[],
  };
}

/** The `@puddleworks/recipe-check` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/recipe-check",
  version: "2026.12.08.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.08.1",
      description:
        "The first version of recipe-check. There is nothing to migrate.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    result: {
      description:
        'One record per run: the recipe id, the @puddleworks/recipes version and recipe index it ran against, and per phrase whether it should match, the recipe it matched (or none), the captured pieces, whether it was executed (or why not: the recipe writes), the answer (answered, empty with the recipe\'s empty answer, or failed) and pass or fail; then the totals. Shown as one line per phrase and a totals line. An id no recipe has gives "No recipe with that id."',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "For one recipe id, send its agreed phrases and the extra phrases set for it through the desk's @puddleworks/recipes match, execute the ones that match it and only read, and say per phrase whether it passed, without calling a model.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        ports.current = context.repoDir ? portsFrom(context) : null;
        context.logger?.info("Checking recipe {recipe}", {
          recipe: args.recipe,
        });
        try {
          const out = await behaviour.run(args, context.globalArgs);
          const body = Array.isArray(out) ? { items: out } : out;
          const result: Result = ResultSchema.parse({
            ...body,
            args,
            ranAt: new Date().toISOString(),
          });
          context.logger?.info(
            "Recipe {recipe}: {passed} passed, {failed} failed, {siblings} sibling, {skipped} skipped of {total}",
            { recipe: args.recipe, ...result.totals },
          );
          const handle = await context.writeResource(
            "result",
            RESULT_NAME,
            result,
          );
          return { dataHandles: [handle] };
        } finally {
          ports.current = null;
        }
      },
    },
  },
};
