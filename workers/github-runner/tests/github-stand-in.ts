// GitHub's queue of one private repository's jobs. The answers are shaped from GitHub's own of
// 24 December 2026, asked for a private repository of a personal account: a scale set, a session, a
// poll of its queue, one job's registration.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

import { listen } from "./listen.ts";

const HOUR = 3_600_000;
/** How long a poll with no news is held open here; GitHub takes fifty seconds. */
const HELD_MS = 150;
const SETS = "/tenant/_apis/runtime/runnerscalesets";
const readNamed = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String }))
);

/** A token as GitHub signs them, as far as anybody here reads it. */
const signed = (word: string, ms: number) => {
  const claims = { exp: Math.floor((Date.now() + ms) / 1000) };
  return `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${word}`;
};

type Body = Readonly<Record<string, Schema.Json>>;

const answer = (response: ServerResponse, status: number, body?: Body) => {
  response.writeHead(status, {
    "content-type": "application/json",
    location: "/elsewhere",
  });
  response.end(body === undefined ? "" : JSON.stringify(body));
};

/** How many jobs a poll says it has room for. */
const roomIn = ({ headers }: IncomingMessage) =>
  Number(headers["x-scalesetmaxcapacity"]);

interface Job {
  readonly name: string;
  state: "assigned" | "over" | "queued" | "running";
}

const about = ({ name }: Job) => ({
  jobDisplayName: name,
  jobId: `id-${name}`,
  ownerName: "Ada",
  repositoryName: "jobs",
  runnerRequestId: 0,
  workflowRunId: 77,
});

/** The jobs of the repository, and the news of them that the listener has not taken off yet. */
const startJobs = () => {
  const jobs: Job[] = [];
  const messages: { readonly body: string; readonly messageId: number }[] = [];
  const state = { capacity: 0, next: 1 };
  const waiting: (() => void)[] = [];
  const count = (...states: readonly Job["state"][]) =>
    jobs.filter((job) => states.includes(job.state)).length;
  const tell = (event: Body) => {
    messages.push({ body: JSON.stringify([event]), messageId: state.next });
    state.next += 1;
    for (const awake of waiting.splice(0)) {
      awake();
    }
  };
  const assign = () => {
    for (const job of jobs) {
      if (
        job.state === "queued" &&
        count("assigned", "running") < state.capacity
      ) {
        job.state = "assigned";
        tell({ messageType: "JobAssigned", ...about(job) });
      }
    }
  };
  const end = (job: Job, result: string | null, runnerName: string) => {
    job.state = "over";
    tell({ messageType: "JobCompleted", result, runnerName, ...about(job) });
  };
  return {
    assigned: () => jobs.find(({ state: now }) => now === "assigned"),
    end,
    jobs,
    /** One poll: what is assigned within `capacity`, then the first news, or none in a while. */
    poll: async (capacity: number) => {
      state.capacity = capacity;
      assign();
      if (messages.length === 0) {
        const { promise, resolve } = Promise.withResolvers<undefined>();
        const awake = () => {
          resolve(undefined);
        };
        waiting.push(awake);
        setTimeout(awake, HELD_MS);
        await promise;
      }
      return messages[0];
    },
    push: (name: string) => {
      jobs.push({ name, state: "queued" });
      assign();
    },
    statistics: () => ({
      totalAssignedJobs: count("assigned", "running"),
      totalAvailableJobs: 0,
      totalRunningJobs: count("running"),
    }),
    takeOff: (id: string | undefined) => {
      const at = messages.findIndex(
        ({ messageId }) => String(messageId) === id
      );
      if (at !== -1) {
        messages.splice(at, 1);
      }
    },
    tell,
  };
};

export const startGitHub = async () => {
  const queue = startJobs();
  /** Every request, as "METHOD /path". */
  const calls: string[] = [];
  /** What the listener said it had room for, poll by poll. */
  const capacities: number[] = [];
  /** The listener of another repository, whose queue never holds a job. */
  const otherCapacities: number[] = [];
  const secrets: string[] = [];
  const runners = new Map<number, string>();
  /** By the end of a request's path: what to answer instead, and how often. */
  const instead = new Map<string, { readonly status: number; times: number }>();
  const state = {
    accessMs: 10 * 60_000,
    public: false,
    runner: 40,
    session: 0,
    sessionOpen: false,
    set: false,
  };
  const keep = (token: string) => {
    secrets.push(token);
    return token;
  };
  let origin = "";

  const session = () => {
    state.session += 1;
    return {
      messageQueueAccessToken: keep(signed(`queue${state.session}`, HOUR)),
      messageQueueUrl: `${origin}/queue/messages?key=${keep(`key-${state.session}`)}`,
      ownerName: "iii",
      sessionId: "5a0b",
      statistics: queue.statistics(),
    };
  };

  type Route = (asked: {
    readonly id: string | undefined;
    readonly request: IncomingMessage;
    readonly response: ServerResponse;
    readonly text: string;
  }) => Promise<void> | void;
  /** By "METHOD /path", its last segment `*` where it is an id. */
  const routes = new Map<string, Route>(
    Object.entries({
      [`DELETE ${SETS}/3/sessions/*`]: ({ response }) => {
        state.sessionOpen = false;
        answer(response, 204);
      },
      "DELETE /queue/messages/*": ({ id, response }) => {
        queue.takeOff(id);
        answer(response, 204);
      },
      "DELETE /tenant/_apis/distributedtask/pools/0/agents/*": ({
        id,
        response,
      }) => {
        answer(response, runners.delete(Number(id)) ? 204 : 404);
      },
      [`GET ${SETS}`]: ({ response }) => {
        const value = state.set ? [{ id: 3, name: "iii" }] : [];
        answer(response, 200, { count: value.length, value });
      },
      "GET /other/queue": ({ request }) => {
        // Held open as GitHub does; the test's end closes it.
        otherCapacities.push(roomIn(request));
      },
      "GET /queue/messages": async ({ request, response }) => {
        capacities.push(roomIn(request));
        const first = await queue.poll(roomIn(request));
        if (first === undefined) {
          answer(response, 202);
          return;
        }
        answer(response, 200, {
          ...first,
          messageType: "RunnerScaleSetJobMessages",
          statistics: queue.statistics(),
        });
      },
      "GET /repos/Ada/jobs": ({ response }) => {
        answer(response, state.public ? 200 : 404, {});
      },
      [`PATCH ${SETS}/3/sessions/*`]: ({ response }) => {
        answer(response, 200, session());
      },
      [`POST ${SETS}`]: ({ response, text }) => {
        state.set = true;
        answer(response, 200, { id: 3, ...readNamed(text) });
      },
      [`POST ${SETS}/3/generatejitconfig`]: ({ response, text }) => {
        const { name } = readNamed(text);
        state.runner += 1;
        runners.set(state.runner, name);
        answer(response, 200, {
          encodedJITConfig: keep(`jit-${name}`),
          runner: { id: state.runner, name },
        });
      },
      [`POST ${SETS}/3/sessions`]: ({ response }) => {
        if (state.sessionOpen) {
          answer(response, 409, {
            typeName: "RunnerScaleSetSessionConflictException",
          });
          return;
        }
        state.sessionOpen = true;
        answer(response, 200, session());
      },
      "POST /actions/runner-registration": ({ response, text }) => {
        const tenant = text.includes('/Ada/jobs"') ? "tenant" : "other";
        answer(response, 200, {
          token: keep(signed("access", state.accessMs)),
          url: `${origin}/${tenant}/`,
        });
      },
    } satisfies Record<string, Route>)
  );
  /** Whatever the other repository's listener asks but its queue. */
  const forOther: Route = ({ response }) => {
    answer(response, 200, {
      id: 9,
      messageQueueAccessToken: keep(signed("other", HOUR)),
      messageQueueUrl: `${origin}/other/queue`,
      sessionId: "7c",
      statistics: { totalAssignedJobs: 0, totalRunningJobs: 0 },
      value: [{ id: 9 }],
    });
  };
  const routeOf = (method: string, pathname: string) =>
    routes.get(`${method} ${pathname}`) ??
    routes.get(`${method} ${pathname.replace(/[^/]+$/u, "*")}`) ??
    (pathname.startsWith("/other/") ? forOther : undefined);

  origin = await listen((request, response, text) => {
    const { pathname } = new URL(request.url ?? "/", origin);
    const method = request.method ?? "";
    calls.push(`${method} ${pathname}`);
    const [, failure] =
      [...instead].find(
        ([end, { times }]) => times > 0 && pathname.endsWith(end)
      ) ?? [];
    if (failure !== undefined) {
      failure.times -= 1;
      // A failure of GitHub's own may repeat what was sent.
      const repeated = `refused ${request.headers.authorization ?? ""}`;
      answer(response, failure.status, { message: repeated });
      return;
    }
    const answering = async () => {
      const route = routeOf(method, pathname);
      if (route === undefined) {
        answer(response, 404);
        return;
      }
      const id = pathname.split("/").at(-1);
      await route({ id, request, response, text });
    };
    answering().catch(() => {
      response.destroy();
    });
  });

  /** A runner has the job, and its registration is used up. */
  const begin = (job: Job, runnerName: string) => {
    job.state = "running";
    queue.tell({ messageType: "JobStarted", runnerName, ...about(job) });
    for (const [id, name] of runners) {
      if (name === runnerName) {
        runners.delete(id);
      }
    }
  };

  return {
    api: origin,
    /** A job that is at work already. */
    begin: (name: string, runnerName: string) => {
      const job: Job = { name, state: "queued" };
      queue.jobs.push(job);
      begin(job, runnerName);
    },
    calls,
    capacities,
    /** The job at work is over. */
    finish: (runnerName: string) => {
      const job = queue.jobs.find(({ state: now }) => now === "running");
      if (job !== undefined) {
        queue.end(job, "succeeded", runnerName);
      }
    },
    instead,
    jobs: queue.jobs,
    otherCapacities,
    /** A job somebody pushed. */
    push: queue.push,
    runners,
    secrets,
    state,
    /** A runner takes the waiting job and is done with it. Answers whether one waited. */
    take: (runnerName: string, result: string | null = "succeeded") => {
      const job = queue.assigned();
      if (job === undefined) {
        return false;
      }
      begin(job, runnerName);
      queue.end(job, result, runnerName);
      return true;
    },
    /** News of any shape. */
    tell: queue.tell,
    /** GitHub takes the waiting job back before any runner had it. */
    withdraw: () => {
      const job = queue.assigned();
      if (job !== undefined) {
        queue.end(job, "canceled", "");
      }
    },
  };
};
