import assert from "node:assert/strict";

import { test } from "vitest";

import { SMALL_TRAIN, SPLIT_TRAIN, splitNote } from "./lander-decision.ts";
import { earlierRuns } from "./lander-runs.ts";
import type { EarlierRunsIo } from "./lander-runs.ts";

const HEAD = "a".repeat(40);
const runWindow = {
  landingRetrySince: "2026-12-18T09:30:00Z",
  verdictsSince: "2026-12-18T09:00:00Z",
};

const run = (id: number, checkSuiteId: number, conclusion: string) =>
  JSON.stringify({
    checkSuiteId,
    conclusion,
    createdAt: "2026-12-18T10:01:00Z",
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
    return requests.map((request) => api(request));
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

  const earlier = await withRepository(
    async () => await earlierRuns("77", io, runWindow)
  );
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

  const earlier = await withRepository(
    async () => await earlierRuns("77", io, runWindow)
  );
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

test("runs cancelled while they waited don't hide the last train that settled", async () => {
  const waited = Array.from({ length: 47 }, (_, index) =>
    run(200 - index, 300 - index, "cancelled")
  );
  const runs = [...waited, run(100, 201, "success")];
  const io = ioWithBatch((args) => {
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return runs.join("\n");
    }
    if (path.includes("check-suites/201/")) {
      return checkRun(502, "finish", "success", 0);
    }
    if (path.includes("check-suites/")) {
      return "";
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(
    async () => await earlierRuns("77", io, runWindow)
  );
  assert.ok(earlier);
  assert.equal(earlier.previous, "default");
});

const readAfter = async (message: string, titles: readonly string[]) =>
  await withRepository(
    async () =>
      await earlierRuns(
        "77",
        ioWithBatch((args) => {
          const path = args.find((argument) => argument.includes("/")) ?? "";
          if (path.includes("land.yml/runs?")) {
            return run(10, 110, "success");
          }
          return path.includes("check-suites/110/")
            ? checkRun(202, "finish", "success", titles.length)
            : titles
                .map((title) => JSON.stringify({ message, title }))
                .join("\n");
        }),
        runWindow
      )
  );

test("the suspects are read from the last finish that settled, beside a train of one too", async () => {
  const suspects = [{ head: HEAD, number: 4 }];
  const note = splitNote("CI was red", suspects);
  const split = await readAfter(note, [SPLIT_TRAIN]);
  assert.equal(split?.previous, "split");
  assert.deepEqual(split?.suspects, suspects);
  const small = await readAfter(note, [SMALL_TRAIN, SPLIT_TRAIN]);
  assert.equal(small?.previous, "small");
  assert.deepEqual(small?.suspects, suspects);
  const cut = await readAfter(note.slice(0, -5), [SPLIT_TRAIN]);
  assert.equal(cut?.previous, "split");
  assert.equal(cut?.suspects, undefined);
});

test("verdict annotations are read only from runs created after the oldest live queue comment", async () => {
  const landing = {
    base: "b".repeat(40),
    number: 8,
    prefix: 1,
    runUrl: "https://github.com/owner/repo/actions/runs/9",
    sha: HEAD,
    tree: "c".repeat(40),
  };
  const calls: string[][] = [];
  const before = JSON.stringify({
    ...JSON.parse(run(10, 110, "failure")),
    createdAt: "2026-12-18T09:00:00Z",
  });
  const after = JSON.stringify({
    ...JSON.parse(run(9, 109, "failure")),
    createdAt: "2026-12-18T10:01:00Z",
  });
  const io = ioWithBatch((args) => {
    calls.push([...args]);
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return [before, after].join("\n");
    }
    if (path.includes("check-suites/109/check-runs")) {
      return [
        checkRun(202, "finish", "failure", 1),
        checkRun(204, "pick", "failure", 1),
      ].join("\n");
    }
    if (path.includes("check-suites/110/check-runs")) {
      return checkRun(201, "pick", "failure", 1);
    }
    if (path.includes("check-runs/202/annotations")) {
      return JSON.stringify({
        message: `#7 at ${HEAD}: proof failed`,
        title: "Lander verdict",
      });
    }
    if (path.includes("check-runs/204/annotations")) {
      return JSON.stringify({
        message: `#8 merged as ${HEAD}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(landing)}`,
        title: "Lander unsaid landing",
      });
    }
    if (path.includes("check-runs/201/annotations")) {
      return JSON.stringify({
        message: `#8 at ${HEAD}: too old to end this queue entry`,
        title: "Lander verdict",
      });
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(
    async () =>
      await earlierRuns("77", io, {
        includeTrainHistory: false,
        landingRetrySince: "2026-12-18T10:00:00Z",
        verdictsSince: "2026-12-18T09:30:00Z",
      })
  );
  assert.ok(earlier);
  assert.deepEqual(earlier.verdicts.get(7), [
    { at: "2026-12-18T10:01:00Z", head: HEAD },
  ]);
  assert.equal(earlier.verdicts.has(8), false);
  assert.deepEqual(earlier.landings, []);
  const annotationRequests = calls.flatMap((args) => {
    const annotationRequest = args.find((argument) =>
      argument.includes("/annotations?")
    );
    return annotationRequest === undefined ? [] : [annotationRequest];
  });
  assert.deepEqual(annotationRequests, [
    "repos/owner/repo/check-runs/202/annotations?per_page=100",
    "repos/owner/repo/check-runs/204/annotations?per_page=100",
  ]);
  assert.deepEqual(
    calls.filter((args) =>
      args.some((argument) => argument.includes("check-suites/"))
    ),
    [
      [
        "--paginate",
        "repos/owner/repo/check-suites/109/check-runs?filter=all&per_page=100",
        "--jq",
        ".check_runs[] | {id, name, status, conclusion, startedAt: .started_at, completedAt: .completed_at, annotationsCount: (.output.annotations_count // 0)}",
      ],
    ]
  );
  assert.ok(
    calls.some((args) =>
      args.some((argument) =>
        argument.includes("created=%3E%3D2026-12-18T09%3A30%3A00Z")
      )
    )
  );
});

test("a recent pre-approval finish can retry landings without reading its pick annotations", async () => {
  const landing = {
    base: "b".repeat(40),
    number: 7,
    prefix: 1,
    runUrl: "https://github.com/owner/repo/actions/runs/10",
    sha: HEAD,
    tree: "c".repeat(40),
  };
  const before = JSON.stringify({
    ...JSON.parse(run(10, 110, "failure")),
    createdAt: "2026-12-18T09:30:00Z",
  });
  const after = JSON.stringify({
    ...JSON.parse(run(9, 109, "failure")),
    createdAt: "2026-12-18T10:01:00Z",
  });
  const calls: string[][] = [];
  const io = ioWithBatch((args) => {
    calls.push([...args]);
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return [before, after].join("\n");
    }
    if (path.includes("check-suites/110/check-runs")) {
      return [
        checkRun(201, "pick", "failure", 1),
        checkRun(202, "finish", "failure", 1),
      ].join("\n");
    }
    if (path.includes("check-suites/109/check-runs")) {
      return checkRun(203, "finish", "failure", 1);
    }
    if (path.includes("check-runs/202/annotations")) {
      return [
        JSON.stringify({
          message: `#7 merged as ${HEAD}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(landing)}`,
          title: "Lander unsaid landing",
        }),
        JSON.stringify({
          message: `#8 at ${HEAD}: this verdict predates the live queue comment`,
          title: "Lander verdict",
        }),
      ].join("\n");
    }
    if (path.includes("check-runs/203/annotations")) {
      return JSON.stringify({
        message: `#7 at ${HEAD}: proof failed after the live queue comment`,
        title: "Lander verdict",
      });
    }
    if (path.includes("check-runs/201/annotations")) {
      return JSON.stringify({
        message: `#9 at ${HEAD}: the pick annotation must not be read`,
        title: "Lander verdict",
      });
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(
    async () =>
      await earlierRuns("77", io, {
        includeTrainHistory: false,
        landingRetrySince: "2026-12-18T09:00:00Z",
        verdictsSince: "2026-12-18T10:00:00Z",
      })
  );
  assert.ok(earlier);
  assert.deepEqual(earlier.landings, [landing]);
  assert.equal(earlier.verdicts.has(7), true);
  assert.equal(earlier.verdicts.has(8), false);
  assert.equal(earlier.verdicts.has(9), false);
  const annotationRequests = calls.flatMap((args) => {
    const annotationRequest = args.find((argument) =>
      argument.includes("/annotations?")
    );
    return annotationRequest === undefined ? [] : [annotationRequest];
  });
  assert.deepEqual(annotationRequests, [
    "repos/owner/repo/check-runs/202/annotations?per_page=100",
    "repos/owner/repo/check-runs/203/annotations?per_page=100",
  ]);
});

test("an empty-queue landing retry reads only finish annotations and skips runs without finish", async () => {
  const landing = {
    base: "b".repeat(40),
    number: 7,
    prefix: 1,
    runUrl: "https://github.com/owner/repo/actions/runs/10",
    sha: HEAD,
    tree: "c".repeat(40),
  };
  const calls: string[][] = [];
  const io = ioWithBatch((args) => {
    calls.push([...args]);
    const path = args.find((argument) => argument.includes("/")) ?? "";
    if (path.includes("actions/workflows/land.yml/runs?")) {
      return [run(11, 111, "failure"), run(10, 110, "failure")].join("\n");
    }
    if (path.includes("check-suites/111/check-runs")) {
      return checkRun(301, "pick", "failure", 1);
    }
    if (path.includes("check-suites/110/check-runs")) {
      return checkRun(202, "finish", "failure", 1);
    }
    if (path.includes("check-runs/202/annotations")) {
      return JSON.stringify({
        message: `#7 merged as ${HEAD}; checking the landed tree and posting its landing comment is pending. ${JSON.stringify(landing)}`,
        title: "Lander unsaid landing",
      });
    }
    if (path.includes("check-runs/301/annotations")) {
      return JSON.stringify({
        message: `#8 at ${HEAD}: no queue is reading verdicts`,
        title: "Lander verdict",
      });
    }
    assert.fail(`unexpected API request: ${args.join(" ")}`);
  });

  const earlier = await withRepository(
    async () =>
      await earlierRuns("77", io, {
        includeTrainHistory: false,
        landingRetrySince: "2026-12-18T09:00:00Z",
        readVerdicts: false,
      })
  );
  assert.ok(earlier);
  assert.deepEqual(earlier.landings, [landing]);
  assert.equal(earlier.verdicts.size, 0);
  const annotationRequests = calls.flatMap((args) => {
    const annotationRequest = args.find((argument) =>
      argument.includes("/annotations?")
    );
    return annotationRequest === undefined ? [] : [annotationRequest];
  });
  assert.deepEqual(annotationRequests, [
    "repos/owner/repo/check-runs/202/annotations?per_page=100",
  ]);
});
