import assert from "node:assert/strict";

import { test } from "vitest";

import { earlierRuns } from "./lander-runs.ts";
import type { EarlierRunsIo } from "./lander-runs.ts";

const HEAD = "a".repeat(40);

const run = (id: number, checkSuiteId: number, conclusion: string) =>
  JSON.stringify({
    checkSuiteId,
    conclusion,
    event: "workflow_run",
    headBranch: "main",
    headRepository: "owner/repo",
    id,
    path: ".github/workflows/land.yml",
    repository: "owner/repo",
    runStartedAt: "2026-12-18T10:00:00Z",
    updatedAt: "2026-12-18T10:01:00Z",
  });

const checkRun = (
  id: number,
  name: string,
  conclusion: string,
  annotationsCount: number,
  startedAt = "2026-12-18T10:00:00Z"
) =>
  JSON.stringify({
    annotationsCount,
    completedAt: "2026-12-18T10:01:00Z",
    conclusion,
    id,
    name,
    startedAt,
    status: "completed",
  });

const withRepository = async <Value>(
  read: () => Value | Promise<Value>
): Promise<Value> => {
  const priorRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "owner/repo";
  try {
    return await read();
  } finally {
    if (priorRepository === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = priorRepository;
    }
  }
};

const ioWithBatch = (api: EarlierRunsIo["api"]): EarlierRunsIo => ({
  api,
  apiBatch: async (requests) => {
    await Promise.resolve();
    return requests.map(api);
  },
});

test("earlier runs request annotations only from annotated lander checks", async () => {
  const calls: string[][] = [];
  const io = ioWithBatch((args) => {
    calls.push([...args]);
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return [run(10, 110, "failure"), run(9, 109, "success")].join("\n");
    }
    if (path.includes("check-suites/110/check-runs")) {
      return [
        checkRun(201, "pick", "failure", 0),
        checkRun(202, "finish", "failure", 1, "2026-12-18T09:50:00Z"),
        checkRun(204, "finish", "success", 0),
        checkRun(203, "test (1 of 2)", "failure", 3),
      ].join("\n");
    }
    if (path.includes("check-suites/109/check-runs")) {
      return [
        checkRun(301, "pick", "success", 0),
        checkRun(302, "finish", "success", 0),
      ].join("\n");
    }
    if (path.includes("check-runs/202/annotations")) {
      return JSON.stringify({
        message: `#7 at ${HEAD}: proof failed`,
        title: "Lander verdict",
      });
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(async () => await earlierRuns("77", io));
  assert.ok(earlier);
  assert.equal(earlier.previous, "default");
  assert.deepEqual(earlier.verdicts.get(7), [
    { at: "2026-12-18T10:01:00Z", head: HEAD },
  ]);

  const annotationReads = calls.filter((args) =>
    args.some(
      (argument) =>
        argument.includes("/check-runs/") &&
        argument.endsWith("/annotations?per_page=100")
    )
  );
  assert.deepEqual(annotationReads, [
    [
      "--paginate",
      "repos/owner/repo/check-runs/202/annotations?per_page=100",
      "--jq",
      '.[] | {title: (.title // ""), message: (.message // "")}',
    ],
  ]);
  assert.ok(
    calls.some((args) =>
      args.some((argument) => argument.includes("filter=all"))
    )
  );
  assert.equal(calls.length, 3);
});

test("thirty cancelled runs with no annotations take thirty one API reads", async () => {
  const runs = Array.from({ length: 30 }, (_, index) =>
    run(130 - index, 230 - index, "cancelled")
  );
  const calls: string[][] = [];
  const io = ioWithBatch((args) => {
    calls.push([...args]);
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return runs.join("\n");
    }
    if (path.includes("check-suites/")) {
      return [
        checkRun(501, "pick", "cancelled", 0),
        checkRun(502, "finish", "cancelled", 0),
      ].join("\n");
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(async () => await earlierRuns("77", io));
  assert.ok(earlier);
  assert.equal(earlier.previous, "unread");
  assert.equal(earlier.verdicts.size, 0);
  assert.equal(calls.length, 31);
  assert.equal(
    calls.some((args) =>
      args.some((argument) => argument.endsWith("/annotations?per_page=100"))
    ),
    false
  );
});
