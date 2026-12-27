/**
 * Tests of CI's publish skip: the publish dry run refuses a version that is
 * already published, so CI asks the registry first and skips only that case.
 * The registry check runs with a stand-in curl (testdata/path-curl); no test
 * reads the network.
 *
 * Run with: make test
 */
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";

const root = new URL("../../", import.meta.url);
const script = new URL(".github/scripts/published-check.sh", root).pathname;
const curlDir = new URL("testdata/path-curl", root).pathname;

const manifest = parse(
  await Deno.readTextFile(new URL("manifest.yaml", root)),
) as { name: string; version: string };

/**
 * Runs the check with the stand-in curl; $GITHUB_OUTPUT goes to stderr. `dir`
 * holds the manifest.yaml it reads (default: the repository root).
 */
async function check(fake: Record<string, string>, dir = root.pathname) {
  const out = await new Deno.Command("bash", {
    args: [script],
    cwd: dir,
    clearEnv: true,
    env: {
      PATH: `${curlDir}:/usr/bin:/bin`,
      GITHUB_OUTPUT: "/dev/stderr",
      ...fake,
    },
  }).output();
  const stdout = new TextDecoder().decode(out.stdout);
  const stderr = new TextDecoder().decode(out.stderr);
  const already = stderr.match(/^already=(.*)$/m)?.[1] ?? null;
  return { code: out.code, stdout, stderr, already };
}

const body = (latestVersion?: string) =>
  JSON.stringify(latestVersion ? { latestVersion } : {});

Deno.test("CI skips the publish job only when the check says the version is already published", async () => {
  const ci = parse(
    await Deno.readTextFile(new URL(".github/workflows/ci.yml", root)),
  ) as { jobs: Record<string, Record<string, unknown>> };
  const published = ci.jobs.published as {
    outputs: Record<string, string>;
    steps: { id?: string; run?: string }[];
  };
  assert(published, "ci.yml has no published job");
  assertEquals(
    published.outputs.already,
    "${{ steps.check.outputs.already }}",
  );
  const step = published.steps.find((s) => s.id === "check");
  assertEquals(step?.run?.trim(), "bash .github/scripts/published-check.sh");
  const publish = ci.jobs.publish;
  assertEquals(publish.needs, "published");
  assertEquals(publish.if, "needs.published.outputs.already != 'true'");
  assertEquals(Object.hasOwn(publish, "continue-on-error"), false);
  assertEquals(Object.hasOwn(published, "continue-on-error"), false);
  // The check runs on every event; a condition on it would skip publish too.
  assertEquals(Object.hasOwn(published, "if"), false);
});

Deno.test("the check says already=true only for the manifest's exact version", async () => {
  const same = await check({
    FAKE_CODE: "200",
    FAKE_BODY: body(manifest.version),
  });
  assertEquals([same.code, same.already], [0, "true"], same.stdout);
  assertStringIncludes(same.stdout, "::notice::");
  // It asks about this extension, with a time limit.
  assertStringIncludes(
    same.stderr,
    `https://swamp-club.com/api/v1/extensions/${
      encodeURIComponent(manifest.name)
    }/latest`,
  );
  assertStringIncludes(same.stderr, "--max-time 30");

  for (
    const [what, fake] of [
      ["an older version", {
        FAKE_CODE: "200",
        FAKE_BODY: body("2026.12.07.1"),
      }],
      ["a newer version", {
        FAKE_CODE: "200",
        FAKE_BODY: body("2026.12.09.1"),
      }],
      ["a version that contains it", {
        FAKE_CODE: "200",
        FAKE_BODY: body(`${manifest.version}0`),
      }],
      ["no version in the answer", { FAKE_CODE: "200", FAKE_BODY: body() }],
      ["never published", { FAKE_CODE: "404", FAKE_BODY: "" }],
    ] as const
  ) {
    const r = await check(fake);
    assertEquals([r.code, r.already], [0, "false"], what);
  }
});

Deno.test("the check compares versions exactly, not as prefixes", async () => {
  const dir = new URL("testdata/manifest-prefix", root).pathname;
  const prefix = await check({
    FAKE_CODE: "200",
    FAKE_BODY: body("2026.12.08.1"),
  }, dir);
  assertEquals([prefix.code, prefix.already], [0, "false"], prefix.stdout);
  // The same fixture's own version does count, so it is the one read.
  const own = await check({
    FAKE_CODE: "200",
    FAKE_BODY: body("2026.12.08.10"),
  }, dir);
  assertEquals([own.code, own.already], [0, "true"], own.stdout);
});

Deno.test("every run of the extension tests may run the check", async () => {
  const ci = parse(
    await Deno.readTextFile(new URL(".github/workflows/ci.yml", root)),
  ) as {
    jobs: {
      test: { steps: { run?: string }[] };
      publish: { with: { tests: string } };
    };
  };
  const runsRun = (command: string | undefined) =>
    /(^|\s)--allow-run(\s|$)/.test(command ?? "");
  const testStep = ci.jobs.test.steps.find((s) =>
    s.run?.includes("extensions/models/")
  );
  assert(runsRun(testStep?.run), `test job: ${testStep?.run}`);
  assert(
    runsRun(ci.jobs.publish.with.tests),
    `publish tests: ${ci.jobs.publish.with.tests}`,
  );
  const make = await Deno.readTextFile(new URL("Makefile", root));
  const line = make.split("\n").find((l) => l.includes("extensions/models/"));
  assert(runsRun(line), `make test: ${line}`);
});

Deno.test("the check fails CI, rather than skipping publish, on any other registry answer", async () => {
  for (
    const [what, fake] of [
      ["a server error", { FAKE_CODE: "500", FAKE_BODY: "oops" }],
      ["a rate limit", { FAKE_CODE: "429", FAKE_BODY: "" }],
      ["no answer", { FAKE_FAIL: "1" }],
      ["a 200 whose body isn't JSON", {
        FAKE_CODE: "200",
        FAKE_BODY: "<html>",
      }],
    ] as const
  ) {
    const r = await check(fake);
    assert(r.code !== 0, `${what}: exit code ${r.code}`);
    assertEquals(r.already, null, what);
  }
});
