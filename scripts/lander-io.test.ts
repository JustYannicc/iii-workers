import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { test } from "vitest";

import {
  api,
  apiBatch,
  currentRateLimitPause,
  git,
  isRateLimitError,
  measurePhase,
  paginatedArgs,
  RateLimitPauseError,
  reportRequestCounts,
  requestCounts,
  recordCandidateRead,
  resetRequestCountsForTests,
  resetRateLimitPauseForTests,
  run,
} from "./lander-io.ts";

test("every lander pagination call site has an endpoint accepted by the page helper", () => {
  const sourceDirectory = new URL(".", import.meta.url);
  const sources = readdirSync(sourceDirectory).filter(
    (name) =>
      /^lander(?:-[^.]+)?\.ts$/u.test(name) &&
      !name.endsWith(".test.ts") &&
      name !== "lander-io.ts"
  );
  let callSites = 0;
  for (const name of sources) {
    const source = readFileSync(new URL(name, sourceDirectory), "utf-8");
    const matches = [
      ...source.matchAll(
        /\[\s*"--paginate"\s*,\s*(?<endpoint>`[^`]+`|"[^"]+")/gu
      ),
    ];
    assert.equal(
      matches.length,
      source.match(/"--paginate"/gu)?.length ?? 0,
      `${name} has a pagination marker without a static endpoint`
    );
    for (const match of matches) {
      const expression = match.groups?.endpoint;
      if (expression === undefined) {
        throw new Error(`${name} has a paginated endpoint`);
      }
      const endpoint = expression
        .slice(1, -1)
        .replaceAll(/\$\{[^}]*\}/gu, "owner/repo");
      assert.doesNotThrow(
        () => paginatedArgs(["--paginate", endpoint], 1),
        `${name} endpoint ${endpoint}`
      );
      callSites += 1;
    }
  }
  assert.ok(callSites > 0);
});

test("API batches use bounded concurrency and return responses in request order", async () => {
  let active = 0;
  let mostActive = 0;
  const responses = await apiBatch(
    [
      ["first"],
      ["second"],
      ["third"],
      ["fourth"],
      ["fifth"],
      ["sixth"],
      ["seventh"],
      ["eighth"],
    ],
    async ([name = ""]) => {
      active += 1;
      mostActive = Math.max(mostActive, active);
      await delay(name === "first" ? 12 : 1);
      active -= 1;
      return name;
    }
  );
  assert.deepEqual(responses, [
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
  ]);
  assert.equal(mostActive, 4);
  assert.equal(active, 0);
});

test("request counts and timings come from the IO seam and reach the step summary", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lander-io-counts-"));
  const fakeGh = path.join(directory, "gh");
  const fakeGit = path.join(directory, "git");
  const summary = path.join(directory, "summary.md");
  const previousPath = process.env.PATH;
  const previousSummary = process.env.GITHUB_STEP_SUMMARY;
  writeFileSync(
    fakeGh,
    [
      "#!/usr/bin/env node",
      "const page = process.argv.some((arg) => arg.includes('page=2')) ? 2 : 1;",
      "if (page === 2 && process.env.LANDER_FAKE_GH_FAILURE === 'rate-limit') {",
      "  process.stderr.write('gh: API rate limit exceeded (HTTP 403)\\n');",
      "  process.exit(1);",
      "}",
      "const next = page === 1 ? 'Link: <https://api.github.com/repos/owner/repo/issues?per_page=1&page=2>; rel=\"next\"\\n' : '';",
      "process.stdout.write('HTTP/2 200 OK\\n' + next + 'content-type: application/json\\n\\n{\"page\":' + page + '}\\n');",
    ].join("\n")
  );
  writeFileSync(
    fakeGit,
    "#!/usr/bin/env node\nprocess.stdout.write('ok\\n');\n"
  );
  chmodSync(fakeGh, 0o755);
  chmodSync(fakeGit, 0o755);
  resetRequestCountsForTests();
  try {
    process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;
    process.env.GITHUB_STEP_SUMMARY = summary;
    api(["repos/owner/repo/issues?per_page=1"]);
    const synchronousPages = api([
      "--paginate",
      "repos/owner/repo/issues?per_page=1",
      "--jq",
      ".[]",
    ]);
    assert.equal(synchronousPages, '{"page":1}\n{"page":2}');
    const userPages = api([
      "--paginate",
      "user/repos?per_page=1",
      "--jq",
      ".[]",
    ]);
    assert.equal(userPages, '{"page":1}\n{"page":2}');
    api(["graphql", "-f", "query=query"]);
    run("gh", ["pr", "view", "1"]);
    const [batchedPages, ...batchedRequests] = await apiBatch([
      ["--paginate", "repos/owner/repo/issues?per_page=1", "--jq", ".[]"],
      ["repos/owner/repo/issues/2"],
      ["graphql", "-f", "query=query"],
    ]);
    assert.equal(batchedPages, '{"page":1}\n{"page":2}');
    assert.deepEqual(batchedRequests, ['{"page":1}', '{"page":1}']);
    recordCandidateRead();
    api(["repos/owner/repo/commits/head/check-runs?filter=all&per_page=100"], {
      firstPage: "N",
    });
    git(["fetch", "origin", "main"]);
    git(["push", "origin", "main"]);
    measurePhase("pick", "probe", () => {});
    reportRequestCounts("pick");

    assert.deepEqual(requestCounts(), {
      rest: 9,
      restTerms: {
        W: 0,
        W6: 0,
        M: 0,
        M6: 0,
        S: 0,
        S6: 0,
        P: 0,
        A: 0,
        A6: 0,
        N: 1,
        K: 0,
        C: 0,
        U: 0,
        V: 0,
        L: 0,
        L6: 0,
        D: 0,
        E: 0,
        other: 8,
      },
      candidateReads: 1,
      graphql: 3,
      gitFetch: 1,
      gitPush: 1,
    });
    const reported = readFileSync(summary, "utf-8");
    assert.match(reported, /lander phase=pick\.probe duration_ms=\d+/u);
    assert.match(
      reported,
      /lander requests step=pick rest_calls=9 graphql_calls=3 git_fetch=1 git_push=1/u
    );
    assert.match(reported, /N=1 2N=1/u);
    assert.doesNotMatch(reported, /GH_TOKEN|#\d+/u);
  } finally {
    process.env.PATH = previousPath;
    if (previousSummary === undefined) {
      delete process.env.GITHUB_STEP_SUMMARY;
    } else {
      process.env.GITHUB_STEP_SUMMARY = previousSummary;
    }
    resetRequestCountsForTests();
    rmSync(directory, { force: true, recursive: true });
  }
});

test("async paginated batches propagate a rate limit from a later page", async () => {
  const directory = mkdtempSync(
    path.join(tmpdir(), "lander-io-page-rate-limit-")
  );
  const fakeGh = path.join(directory, "gh");
  const previousPath = process.env.PATH;
  const previousFailure = process.env.LANDER_FAKE_GH_FAILURE;
  writeFileSync(
    fakeGh,
    [
      "#!/usr/bin/env node",
      "const page = process.argv.some((arg) => arg.includes('page=2')) ? 2 : 1;",
      "if (page === 2) {",
      "  process.stderr.write('gh: API rate limit exceeded (HTTP 403)\\n');",
      "  process.exit(1);",
      "}",
      'process.stdout.write(\'HTTP/2 200 OK\\nLink: <https://api.github.com/repos/owner/repo/issues?per_page=1&page=2>; rel="next"\\ncontent-type: application/json\\n\\n{"page":1}\\n\');',
    ].join("\n")
  );
  chmodSync(fakeGh, 0o755);
  resetRequestCountsForTests();
  resetRateLimitPauseForTests();
  try {
    process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;
    process.env.LANDER_FAKE_GH_FAILURE = "rate-limit";
    await assert.rejects(
      apiBatch([
        ["--paginate", "repos/owner/repo/issues?per_page=1", "--jq", ".[]"],
      ]),
      RateLimitPauseError
    );
    assert.equal(requestCounts().rest, 2);
    assert.ok(currentRateLimitPause() instanceof RateLimitPauseError);
  } finally {
    process.env.PATH = previousPath;
    if (previousFailure === undefined) {
      delete process.env.LANDER_FAKE_GH_FAILURE;
    } else {
      process.env.LANDER_FAKE_GH_FAILURE = previousFailure;
    }
    resetRequestCountsForTests();
    resetRateLimitPauseForTests();
    rmSync(directory, { force: true, recursive: true });
  }
});

test("rate-limit responses are distinguished from ordinary API refusals", () => {
  assert.equal(
    isRateLimitError("gh: API rate limit exceeded (HTTP 403)"),
    true
  );
  assert.equal(
    isRateLimitError("gh: secondary rate limit exceeded (HTTP 429)"),
    true
  );
  assert.equal(isRateLimitError("x-ratelimit-remaining: 0"), false);
  assert.equal(
    isRateLimitError("HTTP/2.0 403 Forbidden\nX-RateLimit-Remaining: 0"),
    false
  );
  assert.equal(isRateLimitError("gh: Not Found (HTTP 404)"), false);
  assert.equal(isRateLimitError("gh: rate limit (HTTP 422)"), false);
});

test("GraphQL rate-limit codes and messages are recognized without an HTTP status", () => {
  assert.equal(isRateLimitError("GraphQL: RATE_LIMITED"), true);
  assert.equal(isRateLimitError('{"errors":[{"type":"RATE_LIMITED"}]}'), true);
  assert.equal(isRateLimitError("API rate limit exceeded"), true);
  assert.equal(isRateLimitError("secondary rate limit"), true);
  assert.equal(isRateLimitError("HTTP/2.0 429 Too Many Requests"), true);
});

test("a rate-limited GitHub push is paused before it can be classified as a refusal", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lander-push-rate-limit-"));
  const fakeGit = path.join(directory, "git");
  const previousPath = process.env.PATH;
  writeFileSync(
    fakeGit,
    "#!/usr/bin/env node\nprocess.stderr.write('remote: API rate limit exceeded by GitHub\\n! [remote rejected] main -> main (rate limit)\\n');\nprocess.exit(1);\n"
  );
  chmodSync(fakeGit, 0o755);
  resetRateLimitPauseForTests();
  try {
    process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;
    let caught: unknown;
    try {
      git(["push", "origin", "main:refs/heads/land-queue/train-1-1"]);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof RateLimitPauseError);
    assert.ok(currentRateLimitPause() instanceof RateLimitPauseError);
  } finally {
    process.env.PATH = previousPath;
    resetRateLimitPauseForTests();
    rmSync(directory, { force: true, recursive: true });
  }
});
