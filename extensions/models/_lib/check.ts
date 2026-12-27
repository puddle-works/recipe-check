/**
 * The check behind `@puddleworks/recipe-check`'s `run`: for one recipe id,
 * send its agreed phrases and the phrases file's extras through the desk's
 * @puddleworks/recipes match and execute, and say per phrase whether it
 * passed. Everything outside comes in through {@link Ports}, so tests use
 * fakes.
 *
 * @module
 */
import { parse } from "jsr:@std/yaml@1.3.0";

/** The desk's @puddleworks/recipes behaviour this check matches and runs with. */
export const RECIPES_DEF = "recipe-check-recipes";
/** This check's own extension: its recipe is never executed from here. */
export const OWN_EXTENSION = "@puddleworks/recipe-check";
/** The most phrases one run checks. */
export const MAX_PHRASES = 40;
/** No execute starts once this long has passed since the run started. */
export const EXECUTE_BUDGET_MS = 6_000;
/** No phrase starts once this long has passed since the run started. */
export const PHRASE_BUDGET_MS = 10_000;
/** The engine's built-in recipes, which it loads after the packs. */
const BUILT_INS = ["git-status", "git-log", "git-branch"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What `runModel` gives back. */
export type RunResult =
  | {
    ok: true;
    resources: { specName?: string; attributes?: unknown }[];
  }
  | { ok: false; error: { message: string } };

/** A data record, as readModelData and queryData give it. */
export interface DataRecord {
  name?: string;
  attributes: unknown;
}

/** What the check reaches outside itself. */
export interface Ports {
  /** The repo this run is in. */
  repoDir: string;
  /** The home folder, for `~` in the settings. */
  home: string;
  /** Milliseconds, for the time budget. */
  now: () => number;
  realPath: (path: string) => Promise<string>;
  /** A file's text, or null when it does not exist. */
  readFile: (path: string) => Promise<string | null>;
  runModel: (call: {
    definition: string;
    method: string;
    arguments: Record<string, unknown>;
  }) => Promise<RunResult>;
  readModelData: (modelName: string, specName: string) => Promise<DataRecord[]>;
  queryData: (predicate: string) => Promise<DataRecord[]>;
}

/** The settings the check uses. */
export interface Settings {
  deskDir: string;
  phrasesFile: string;
}

/** How one phrase came out. */
export type Status = "passed" | "failed" | "sibling" | "notExecuted" | "notRun";

/** One phrase's result. */
export interface PhraseResult {
  phrase: string;
  expect: "match" | "noMatch";
  from: "request" | "file";
  /** The recipe it matched, or null for none. */
  matched: string | null;
  captures: string[];
  executed: boolean;
  /** Why it was not executed or not run; null when that does not apply. */
  notExecuted: string | null;
  answer: "answered" | "empty" | "failed" | null;
  /** The answer's first 300 characters. */
  text: string;
  error: string;
  ms: number;
  status: Status;
  passed: boolean;
}

/** The counts. */
export interface Totals {
  passed: number;
  failed: number;
  siblings: number;
  skipped: number;
  total: number;
}

/** What one run finds. */
export interface Check {
  recipe: string;
  found: boolean;
  recipesVersion: string;
  index: { syncedAt: string | null; synced: boolean };
  /** Set when the recipe was written for an older version of its request. */
  sourceVersion: string;
  /** Set when nothing could be checked. */
  error: string;
  items: PhraseResult[];
  totals: Totals;
  heading: string;
  summary: string;
  lines: { text: string }[];
}

interface RecipeInfo {
  id: string;
  extension: string;
  empty?: string;
  source?: { url: string; version?: number };
}

interface Phrase {
  phrase: string;
  expect: "match" | "noMatch";
  from: "request" | "file";
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function expand(path: string, home: string, base?: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}/${path.slice(2)}`;
  if (base !== undefined && !path.startsWith("/")) return `${base}/${path}`;
  return path;
}

async function recipesVersion(deskDir: string, ports: Ports): Promise<string> {
  try {
    const text = await ports.readFile(
      `${deskDir}/.swamp/pulled-extensions/@puddleworks/recipes/manifest.yaml`,
    );
    const doc = text === null ? null : parse(text);
    const version = isObj(doc) ? doc.version : undefined;
    return typeof version === "string" && version ? version : "unknown";
  } catch {
    return "unknown";
  }
}

function attributesOf(r: RunResult, specName: string): Obj | undefined {
  if (!r.ok) return undefined;
  const a = r.resources.find((x) => x.specName === specName)?.attributes;
  return isObj(a) ? a : undefined;
}

/** The data from a run, or the behaviour's latest of that spec. */
async function dataOf(
  r: RunResult,
  specName: string,
  ports: Ports,
): Promise<Obj | undefined> {
  const a = attributesOf(r, specName);
  if (a || !r.ok) return a;
  const latest = (await ports.readModelData(RECIPES_DEF, specName))[0]
    ?.attributes;
  return isObj(latest) ? latest : undefined;
}

function syncedAt(index: unknown): string | null {
  return isObj(index) && typeof index.syncedAt === "string"
    ? index.syncedAt
    : null;
}

function info(raw: unknown): RecipeInfo | null {
  if (!isObj(raw) || typeof raw.id !== "string") return null;
  const source = isObj(raw.source) && typeof raw.source.url === "string"
    ? {
      url: raw.source.url,
      ...(typeof raw.source.version === "number"
        ? { version: raw.source.version }
        : {}),
    }
    : undefined;
  return {
    id: raw.id,
    extension: typeof raw.extension === "string" ? raw.extension : "",
    ...(typeof raw.empty === "string" ? { empty: raw.empty } : {}),
    ...(source ? { source } : {}),
  };
}

/** The recipe with this id, in the order the engine loads them. */
function findRecipe(
  id: string,
  localYaml: string | null,
  index: unknown,
): RecipeInfo | null {
  let local: unknown[] = [];
  try {
    const doc = localYaml === null ? null : parse(localYaml);
    if (isObj(doc) && Array.isArray(doc.recipes)) local = doc.recipes;
  } catch { /* the engine reads no local recipes from a bad file either */ }
  const pack = isObj(index) && Array.isArray(index.recipes)
    ? index.recipes.map((r) => (isObj(r) ? r.recipe : undefined))
    : [];
  for (const raw of [...local, ...pack]) {
    const r = info(raw);
    if (r?.id === id) return r;
  }
  return BUILT_INS.includes(id) ? { id, extension: "" } : null;
}

/** The request id a source names, only when it is shaped like one. */
function requestId(source: { url: string } | undefined): string | null {
  if (!source) return null;
  let path: string;
  try {
    path = new URL(source.url).pathname;
  } catch {
    return null;
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  return UUID.test(last) ? last.toLowerCase() : null;
}

async function requestPhrases(
  recipe: RecipeInfo,
  ports: Ports,
): Promise<{ phrases: string[]; version?: number }> {
  const id = requestId(recipe.source);
  if (!id) return { phrases: [] };
  // Capture writes the outcome-spec/v1 document as its outcomeSpec resource;
  // another spec of the same type could reuse the name.
  const records = await ports.queryData(
    `modelType == "@puddleworks/capture/requests" && specName == "outcomeSpec" && name == "outcome-spec-${id}"`,
  );
  const spec = isObj(records[0]?.attributes) &&
      isObj((records[0].attributes as Obj).specification)
    ? (records[0].attributes as Obj).specification as Obj
    : {};
  const examples = isObj(spec.recipe) && Array.isArray(spec.recipe.examples)
    ? spec.recipe.examples
    : [];
  return {
    phrases: examples.flatMap((e) =>
      isObj(e) && typeof e.phrase === "string" ? [e.phrase] : []
    ),
    ...(typeof spec.version === "number" ? { version: spec.version } : {}),
  };
}

async function filePhrases(
  path: string,
  id: string,
  ports: Ports,
): Promise<{ match: string[]; noMatch: string[] }> {
  const text = await ports.readFile(path);
  if (text === null) return { match: [], noMatch: [] };
  const bad = (why: string) => new Error(`The phrases file ${path} ${why}.`);
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    throw bad("is not valid YAML");
  }
  if (doc === null || doc === undefined) return { match: [], noMatch: [] };
  if (!isObj(doc)) throw bad("must map recipe ids to {match, noMatch}");
  const entry = doc[id];
  if (entry === undefined || entry === null) return { match: [], noMatch: [] };
  if (!isObj(entry)) {
    throw bad(`has ${id} set to something other than {match, noMatch}`);
  }
  const list = (key: "match" | "noMatch"): string[] => {
    const v = entry[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every((p) => typeof p === "string")) {
      throw bad(
        `has ${id}.${key} set to something other than a list of phrases`,
      );
    }
    return v;
  };
  return { match: list("match"), noMatch: list("noMatch") };
}

function dedupe(phrases: Phrase[]): Phrase[] {
  const seen = new Set<string>();
  return phrases.flatMap((p) => {
    const phrase = p.phrase.trim();
    const key = phrase.toLowerCase();
    if (!phrase || seen.has(key)) return [];
    seen.add(key);
    return [{ ...p, phrase }];
  });
}

function blank(p: Phrase): PhraseResult {
  return {
    ...p,
    matched: null,
    captures: [],
    executed: false,
    notExecuted: null,
    answer: null,
    text: "",
    error: "",
    ms: 0,
    status: "failed",
    passed: false,
  };
}

async function checkPhrase(
  p: Phrase,
  recipe: RecipeInfo,
  deskDir: string,
  ports: Ports,
  elapsed: () => number,
): Promise<PhraseResult> {
  const out = blank(p);
  const m = await ports.runModel({
    definition: RECIPES_DEF,
    method: "match",
    arguments: { text: p.phrase, repoDir: deskDir },
  });
  if (!m.ok) {
    out.error = `match failed: ${m.error.message}`;
    return out;
  }
  const match = await dataOf(m, "match", ports);
  if (!match) {
    out.error = "match returned no match data";
    return out;
  }
  const matched = match.matched === true && typeof match.recipeId === "string"
    ? match.recipeId
    : null;
  out.matched = matched;
  out.captures = Array.isArray(match.captures)
    ? match.captures.map(String)
    : [];
  if (p.expect === "noMatch") {
    out.status = matched === recipe.id ? "failed" : "passed";
    out.passed = out.status === "passed";
    return out;
  }
  if (matched !== recipe.id) {
    const mine = requestId(recipe.source);
    const theirs = isObj(match.source) && typeof match.source.url === "string"
      ? requestId({ url: match.source.url })
      : null;
    if (matched !== null && p.from === "request" && mine && theirs === mine) {
      out.status = "sibling";
    }
    return out;
  }
  const notExecuted = match.effects === "write"
    ? "the recipe writes"
    : recipe.extension === OWN_EXTENSION
    ? "this check's own recipe"
    : elapsed() >= EXECUTE_BUDGET_MS
    ? "time limit"
    : null;
  if (notExecuted) {
    out.notExecuted = notExecuted;
    out.status = notExecuted === "time limit" ? "notExecuted" : "passed";
    out.passed = out.status === "passed";
    return out;
  }
  out.executed = true;
  const x = await ports.runModel({
    definition: RECIPES_DEF,
    method: "execute",
    arguments: {
      recipeId: recipe.id,
      captures: out.captures,
      repoDir: deskDir,
      mode: "shadow",
      sessionId: "recipe-check",
    },
  });
  out.answer = "failed";
  if (!x.ok) {
    out.error = `execute failed: ${x.error.message}`;
    return out;
  }
  const result = await dataOf(x, "result", ports);
  const text = typeof result?.text === "string" ? result.text : "";
  out.text = text.slice(0, 300);
  if (result?.ok !== true) {
    out.error = typeof result?.error === "string" && result.error
      ? result.error
      : "execute returned no result";
    return out;
  }
  if (result.action !== "ran") {
    out.error = [`action ${String(result.action)}`, text].filter(Boolean)
      .join(": ");
    return out;
  }
  if (text === "") {
    out.error = "the answer was empty";
    return out;
  }
  out.answer = recipe.empty !== undefined && text === recipe.empty
    ? "empty"
    : "answered";
  out.status = "passed";
  out.passed = true;
  return out;
}

function line(r: PhraseResult, id: string): string {
  const q = `"${r.phrase}"`;
  const caps = r.captures.length ? ` (captures ${r.captures.join(", ")})` : "";
  switch (r.status) {
    case "sibling":
      return `BELONGS ${q}: belongs to ${r.matched}`;
    case "notRun":
      return `SKIP ${q}: not run: ${r.notExecuted}`;
    case "notExecuted":
      return `SKIP ${q}: matched ${id}${caps}, not executed: ${r.notExecuted}`;
  }
  const word = r.passed ? "PASS" : "FAIL";
  if (r.expect === "noMatch") {
    if (r.error) return `FAIL ${q} (should not match): ${r.error}`;
    return r.matched === id
      ? `FAIL ${q}: should not match ${id}, but did`
      : `PASS ${q} (should not match): matched ${r.matched ?? "no recipe"}`;
  }
  if (r.matched === null) {
    return r.error ? `FAIL ${q}: ${r.error}` : `FAIL ${q}: matched no recipe`;
  }
  if (r.matched !== id) return `FAIL ${q}: matched ${r.matched}, not ${id}`;
  if (r.notExecuted) {
    return `${word} ${q}: ${id}${caps}, not executed: ${r.notExecuted}`;
  }
  return r.passed
    ? `${word} ${q}: ${id}${caps}, ${r.answer}`
    : `${word} ${q}: ${id}${caps}, failed: ${r.error}`;
}

function totalsOf(items: PhraseResult[]): Totals {
  const n = (s: Status[]) => items.filter((i) => s.includes(i.status)).length;
  return {
    passed: n(["passed"]),
    failed: n(["failed"]),
    siblings: n(["sibling"]),
    skipped: n(["notExecuted", "notRun"]),
    total: items.length,
  };
}

function summaryOf(
  items: PhraseResult[],
  t: Totals,
  unreached: string,
): string {
  const failed = items.filter((i) => i.status === "failed").map((i) =>
    `"${i.phrase}"`
  );
  const parts = [
    `${t.passed} passed, ${t.failed} failed` +
    (failed.length
      ? `: ${failed.slice(0, 3).join(", ")}` +
        (failed.length > 3 ? ` and ${failed.length - 3} more` : "")
      : ""),
  ];
  if (t.siblings) parts.push(`${t.siblings} belong to sibling recipes`);
  const count = (s: Status, why: string) =>
    items.filter((i) => i.status === s && i.notExecuted === why).length;
  const late = count("notExecuted", "time limit");
  const lateRun = count("notRun", "time limit");
  const over = count("notRun", "more than 40");
  if (late) parts.push(`${late} not executed: time limit`);
  if (lateRun) parts.push(`${lateRun} not run: time limit`);
  if (late || lateRun) parts.push("every run stops at 10 s");
  if (over) parts.push(`${over} not run: more than ${MAX_PHRASES}`);
  if (unreached) parts.push(unreached);
  return parts.join("; ") + ".";
}

function emptyCheck(recipe: string, recipesVersion: string): Check {
  return {
    recipe,
    found: false,
    recipesVersion,
    index: { syncedAt: null, synced: false },
    sourceVersion: "",
    error: "",
    items: [],
    totals: { passed: 0, failed: 0, siblings: 0, skipped: 0, total: 0 },
    heading: "",
    summary: "",
    lines: [],
  };
}

/** Check one recipe; see the module description. */
export async function checkRecipe(
  recipeArg: string,
  settings: Settings,
  ports: Ports,
): Promise<Check> {
  const start = ports.now();
  const elapsed = () => ports.now() - start;
  const deskDir = expand(settings.deskDir, ports.home).replace(/\/+$/, "");
  const [desk, here] = await Promise.all([
    ports.realPath(deskDir),
    ports.realPath(ports.repoDir),
  ]);
  if (desk !== here) {
    throw new Error(
      `recipe-check must run in the desk: deskDir is ${deskDir}, but this run ` +
        `is in ${ports.repoDir}. Create recipe-check-model in the desk and run it there.`,
    );
  }
  const id = recipeArg.trim().toLowerCase();
  const check = emptyCheck(id, await recipesVersion(deskDir, ports));

  // The index: sync when there is none or another recipes behaviour has a newer one.
  let index: unknown =
    (await ports.readModelData(RECIPES_DEF, "recipeIndex")).find((r) =>
      r.name === "recipe-index"
    )?.attributes ?? null;
  const own = syncedAt(index);
  const newest = (await ports.queryData(
    'modelType == "@puddleworks/recipes" && specName == "recipeIndex"',
  )).map((r) => syncedAt(r.attributes)).filter((t): t is string => t !== null)
    .reduce<string | null>(
      (a, t) => (a === null || Date.parse(t) > Date.parse(a) ? t : a),
      null,
    );
  let syncNote = "";
  if (
    own === null || (newest !== null && Date.parse(newest) > Date.parse(own))
  ) {
    const s = await ports.runModel({
      definition: RECIPES_DEF,
      method: "sync",
      arguments: { repoDir: deskDir },
    });
    if (s.ok) {
      index = await dataOf(s, "recipeIndex", ports) ?? index;
      check.index.synced = true;
    } else if (own === null) {
      check.error = `Could not sync the ${RECIPES_DEF} recipe index: ` +
        `${s.error.message}. Is ${RECIPES_DEF} created in the desk? See the README.`;
      check.heading = `Recipe ${id} not checked.`;
      check.lines = [{ text: check.error }];
      return check;
    } else {
      syncNote =
        `; could not sync (${s.error.message}), using the index from ${own}`;
    }
  }
  check.index.syncedAt = syncedAt(index);

  const recipe = findRecipe(
    id,
    await ports.readFile(`${deskDir}/puddlerouter.yaml`),
    index,
  );
  if (!recipe) return check;
  check.found = true;

  const request = await requestPhrases(recipe, ports);
  const file = await filePhrases(
    expand(settings.phrasesFile, ports.home, deskDir),
    id,
    ports,
  );
  const from = request.version;
  const wrote = recipe.source?.version;
  if (wrote !== undefined && from !== undefined && wrote !== from) {
    check.sourceVersion =
      `recipe written for version ${wrote}, request now at version ${from}`;
  }
  const phrases = dedupe([
    ...request.phrases.map((phrase) => ({
      phrase,
      expect: "match" as const,
      from: "request" as const,
    })),
    ...file.match.map((phrase) => ({
      phrase,
      expect: "match" as const,
      from: "file" as const,
    })),
    ...file.noMatch.map((phrase) => ({
      phrase,
      expect: "noMatch" as const,
      from: "file" as const,
    })),
  ]);

  for (const [n, p] of phrases.entries()) {
    const began = ports.now();
    let r: PhraseResult;
    if (n >= MAX_PHRASES) {
      r = {
        ...blank(p),
        status: "notRun",
        notExecuted: `more than ${MAX_PHRASES}`,
      };
    } else if (elapsed() >= PHRASE_BUDGET_MS) {
      r = { ...blank(p), status: "notRun", notExecuted: "time limit" };
    } else {
      r = await checkPhrase(p, recipe, deskDir, ports, elapsed);
    }
    r.ms = ports.now() - began;
    check.items.push(r);
  }

  check.totals = totalsOf(check.items);
  const reached = check.items.some((i) =>
    i.expect === "match" && i.status !== "notRun" && i.matched === id
  );
  const tried = check.items.some((i) =>
    i.expect === "match" && i.status !== "notRun"
  );
  const unreached = tried && !reached ? `no phrase reached ${id}` : "";
  const notes = [
    `@puddleworks/recipes ${check.recipesVersion}`,
    `index synced ${check.index.syncedAt ?? "never"}` +
    (check.index.synced ? " (synced now)" : "") + syncNote,
    check.sourceVersion,
    unreached,
  ].filter(Boolean);
  check.heading = `Recipe ${id} (${notes.join(", ")}):`;
  if (check.items.length === 0) {
    check.lines = [{
      text:
        `No phrases for ${id}: its request has no examples and the phrases file has none for it.`,
    }];
    check.summary = "Nothing checked.";
    return check;
  }
  const order = (r: PhraseResult) => (r.status === "failed" ? 0 : 1);
  check.lines = [...check.items].sort((a, b) => order(a) - order(b))
    .map((r) => ({ text: line(r, id) }));
  check.summary = summaryOf(check.items, check.totals, unreached);
  return check;
}
