// What a retry or a cancel in the person's own project may run, stop or let go on: only plain jobs,
// as GitLab's own record of the pipeline and its configuration both have them.
import type { Answer } from "connect/testing";
import { describe, test } from "vitest";

import { job, ok } from "./fixtures.ts";
import {
  P,
  TEST,
  asksInstead,
  cancelJob,
  cancelPipeline,
  graph,
  inGraph,
  lint,
  ofMr,
  refusal,
  retryJob,
  retryPipeline,
  runs,
  says,
  there,
} from "./own-world.ts";
import type { Answers, InGraph } from "./own-world.ts";

const deploy = (status: string, more: Partial<InGraph> = {}) =>
  inGraph(5002, "deploy", status, more);
/** What GitLab says of the pipeline's jobs, and of its configuration. */
const jobsAre = (graphql: Answer, configured: Answer = lint()) => ({
  "/api/graphql": graphql,
  [`${P}/ci/lint`]: configured,
});

/** What the configuration says of a job beside what every job has. */
const saying = (keywords: Readonly<Record<string, string>>) =>
  jobsAre(graph(), lint({}, { keywords }));

const review = { expandedEnvironmentName: "review/12" };

describe.each([retryJob, retryPipeline])("what $id sets going", (one) => {
  test("plain jobs run again, whatever is done or waits for a person", async () => {
    const jobs = [
      TEST,
      inGraph(5003, "build", "SUCCESS", review),
      deploy("SKIPPED", review),
      inGraph(5004, "publish", "MANUAL", review),
    ];
    await runs(one, jobsAre(graph(jobs, { byHand: [5002, 5004] })));
    await runs(one, jobsAre(graph([TEST, deploy("SKIPPED")])));
  });

  const deploys = lint({ deploy: "review/12" });
  test.each<[string, Answers]>([
    ["has an environment", jobsAre(graph([{ ...TEST, ...review }]))],
    [
      "has one only in the configuration, once it is deleted",
      jobsAre(graph(), lint({ test: "review/12" })),
    ],
    ["was started by hand", jobsAre(graph([TEST], { byHand: [5001] }))],
    ["was started after a delay", jobsAre(graph([TEST], { delayed: [5001] }))],
    ["publishes Pages", saying({ test: "  pages: true\n" })],
    ["makes a release", saying({ test: "  release:\n    tag_name: v1\n" })],
    [
      "holds what others wait for",
      saying({ test: "  resource_group: production\n" }),
    ],
    [
      "is the one that publishes Pages by its name",
      jobsAre(graph([{ ...TEST, name: "pages" }]), lint({ pages: null })),
    ],
    ["starts another pipeline", jobsAre(graph([{ ...TEST, kind: "BRIDGE" }]))],
    ["is of no kind GitLab says", jobsAre(says({ data: null }))],
    [
      "is not in the configuration",
      jobsAre(graph([{ ...TEST, name: "test 2/3" }])),
    ],
    [
      "sets off a deployment that waited for it",
      jobsAre(graph([TEST, deploy("SKIPPED", review)])),
    ],
    [
      "sets off one the configuration alone shows",
      jobsAre(graph([TEST, deploy("CREATED")]), deploys),
    ],
    [
      "sets off a delayed one that waited for it",
      jobsAre(graph([TEST, deploy("CREATED")], { delayed: [5002] })),
    ],
    [
      "sets off a release that waited for it",
      jobsAre(
        graph([TEST, deploy("SKIPPED")]),
        lint({}, { keywords: { deploy: "  release: {}\n" } })
      ),
    ],
    [
      "sets off another pipeline",
      jobsAre(graph([TEST, deploy("SKIPPED", { kind: "BRIDGE" })])),
    ],
  ])("asks for a job that %s", async (_, answers) => {
    await asksInstead(one, answers);
  });

  test.each<[string, Answers]>([
    ["GraphQL refuses", jobsAre(refusal(403))],
    ["GraphQL names an error", jobsAre(graph([TEST], { errors: ["x"] }))],
    [
      "there are more jobs than one page",
      jobsAre(graph([TEST], { hasNextPage: true })),
    ],
    ["the configuration is refused", jobsAre(graph(), refusal(404))],
    [
      "the configuration is not valid",
      jobsAre(graph(), lint({}, { valid: false })),
    ],
    [
      "the pipeline names no commit",
      { [`${P}/pipelines/900`]: ok({ ...ofMr, sha: null }) },
    ],
  ])("asks when %s", async (_, answers) => {
    await asksInstead(one, answers);
  });
});

test("another deployment that failed or was cancelled asks for the pipeline, not for one job beside it", async () => {
  await Promise.all(
    ["FAILED", "CANCELED"].map(async (status) => {
      const answers = jobsAre(graph([TEST, deploy(status, review)]));
      await asksInstead(retryPipeline, answers);
      await runs(retryJob, answers);
    })
  );
});

test("a job that succeeded is looked at when it is the one to repeat", async () => {
  const done = { ...TEST, status: "SUCCESS" };
  await runs(retryJob, jobsAre(graph([done])));
  await asksInstead(retryJob, jobsAre(graph([done], { byHand: [5001] })));
  await asksInstead(retryJob, jobsAre(graph([{ ...done, id: "x/15001" }])));
});

test.each([retryJob, retryPipeline])(
  "$id refuses what no merge request of the project started",
  async (one) => {
    const others = [
      ...["push", "schedule", "parent_pipeline", null].map((source) => ({
        ...ofMr,
        source,
      })),
      ...["fix/thing", null].map((ref) => ({ ...ofMr, ref })),
    ];
    await Promise.all(
      others.map(async (started) => {
        await asksInstead(one, { [`${P}/pipelines/900`]: ok(started) });
      })
    );
    await asksInstead(one, {
      [`${P}/merge_requests/12`]: ok({ ...there, source_project_id: 9 }),
    });
  }
);

test("a job is judged by its pipeline, not by what it says of it", async () => {
  await asksInstead(retryJob, {
    [`${P}/jobs/5001`]: ok({ ...job, pipeline: ofMr }),
    [`${P}/pipelines/900`]: ok({ ...ofMr, source: "push" }),
  });
  await asksInstead(retryJob, {
    [`${P}/jobs/5001`]: ok({ ...job, pipeline: null }),
  });
});

describe("what a cancel stops and lets go on", () => {
  const running = { ...TEST, status: "RUNNING" };

  test("plain jobs are cancelled, whatever is done or waits for a person", async () => {
    const jobs = [
      running,
      inGraph(5003, "build", "SUCCESS", review),
      deploy("CREATED", review),
    ];
    const answers = jobsAre(graph(jobs, { byHand: [5002] }));
    await runs(cancelJob, answers);
    await runs(cancelPipeline, answers);
  });

  test.each([cancelJob, cancelPipeline])(
    "$id asks when it stops a deployment halfway, or one GitLab does not say",
    async (one) => {
      await asksInstead(one, jobsAre(graph([{ ...running, ...review }])));
      await asksInstead(one, jobsAre(graph([running]), refusal(403)));
      await asksInstead(one, jobsAre(refusal(403)));
    }
  );

  test.each([cancelJob, cancelPipeline])(
    "$id asks for a deployment that has not begun: it may before the cancel arrives",
    async (one) => {
      const waiting = deploy("CREATED", review);
      await asksInstead(one, jobsAre(graph([running, waiting])));
    }
  );

  test("a pipeline that started another asks, since that one stops too", async () => {
    const started = deploy("SUCCESS", { kind: "BRIDGE" });
    await asksInstead(cancelPipeline, jobsAre(graph([running, started])));
  });

  test.each([cancelJob, cancelPipeline])(
    "$id asks when another pipeline started this one, or GitLab does not say",
    async (one) => {
      await Promise.all(
        ["parent_pipeline", "pipeline", null].map(async (source) => {
          await asksInstead(one, {
            [`${P}/pipelines/900`]: ok({ ...ofMr, source }),
          });
        })
      );
      await runs(one, {
        [`${P}/pipelines/900`]: ok({ ...ofMr, source: "push" }),
      });
    }
  );
});
