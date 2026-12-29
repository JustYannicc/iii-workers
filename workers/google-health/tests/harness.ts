// The worker's functions on a test worker, with connect standing in (its requests and its list of
// accounts), iii's storage worker in memory, and Google Health answered by the fake in
// live/fake-api.ts. The worker's clock stands
// at a fixed instant, NOW, so no test depends on the day it runs; days are counted back from it.
import assert from "node:assert/strict";

import { listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent, withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Clock, Context, Effect, Layer } from "effect";
import type { Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import type { HealthRecord, PullOutput } from "health/contracts";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { putObject } from "iii-effect-adapters/storage";

import { answerHealth } from "../live/fake-api.ts";
import type { HealthData } from "../live/fake-api.ts";
import { pull } from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { addDays, asJson, bodyOf } from "../src/points.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";

/** The instant the worker's clock stands at in every test: noon UTC. */
export const NOW = Date.parse("2026-12-10T12:00:00Z");

export const today = new Date(NOW).toISOString().slice(0, 10);

/** The worker's clock, standing at NOW. */
const fixedClock = Layer.effectContext(
  Effect.gen(function* standing() {
    const clock = yield* TestClock.make();
    yield* clock.setTime(NOW);
    return Context.make(Clock.Clock, clock);
  })
);

/** A Google account as connect lists it, with Google Health on unless `services` say otherwise. */
export const account = (
  name: string,
  fields: Partial<Account> = {}
): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google-health",
  services: ["google-health"],
  sign_in_url: `https://engine.example.com/connect/start?service=google-health&account=${name}`,
  status: "connected",
  ...fields,
});

/** The accounts connect lists unless a test says otherwise: one, `personal`. */
export const ONE = [account("personal")];

/** The day `days` before today, YYYY-MM-DD. */
export const ago = (days: number) => addDays(today, -days);

/** A moment on the day `days` before today, at a UTC time such as 07:05:00. */
export const at = (days: number, time: string) => `${ago(days)}T${time}Z`;

/** What iii's storage stand-in holds, by `bucket/key`. A bucket named `missing` is refused. */
export const stored = new Map<string, Buffer>();

const storage = serve(
  implement(putObject, ({ body_base64: body, bucket, key }) =>
    bucket === "missing"
      ? Effect.die(new Error("no such bucket"))
      : Effect.sync(() => {
          const bytes = Buffer.from(body, "base64");
          stored.set(`${bucket}/${key}`, bytes);
          return { etag: "e1", size: bytes.length };
        })
  )
);

export const tunedWith = (
  tuned: Partial<Settings> = {},
  accounts: readonly Account[] = ONE
) =>
  Layer.mergeAll(
    served.pipe(
      Layer.provide(
        settings.of({
          backfillFrom: "",
          // As rereadDays, so a test reaches back further only when it says so.
          lateDays: 3,
          pageSize: 1000,
          rereadDays: 3,
          rereadEveryMinutes: 60,
          requestsPerPull: 30,
          ...tuned,
        })
      ),
      Layer.provide(fixedClock)
    ),
    storage,
    serve(
      implement(listAccounts, (given) =>
        Effect.succeed({
          accounts: accounts.filter(
            (each) =>
              given.service === undefined || each.service === given.service
          ),
        })
      )
    )
  );

type Reply = Answer | ConnectFailure;

/** The field at a path in a sent body (the body itself with no path), or undefined. */
export const fieldOf = (sent: Sent | undefined, ...keys: readonly string[]) => {
  let inside: Schema.Json | undefined = bodyOf(sent?.body);
  for (const key of keys) {
    inside = asJson(inside)?.[key];
  }
  return inside;
};

/** Answer from fake data, or from a function that may answer first (a failure, a 429). */
export const standIn = (
  data: HealthData,
  tuned: Partial<Settings> = {},
  first?: (sent: Sent, index: number) => Reply | undefined,
  accounts: readonly Account[] = ONE
) => {
  let index = 0;
  return withConnect(
    tunedWith(tuned, accounts),
    (sent) => {
      const given = first?.(sent, index);
      index += 1;
      return (
        given ??
        answerHealth(data, sent) ?? {
          body: { error: { code: 404, message: "Not Found" } },
          status: 404,
        }
      );
    },
    { service: service.service }
  );
};

/** One pull from a cursor, or from the beginning: its answer and the requests it sent. */
export const pulled = async (
  data: HealthData,
  cursor?: string,
  tuned: Partial<Settings> = {},
  first?: (sent: Sent, index: number) => Reply | undefined,
  accounts: readonly Account[] = ONE
) => {
  const { run, sent } = standIn(data, tuned, first, accounts);
  const result = await run(call(pull, cursor === undefined ? {} : { cursor }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { output: result.success, sent };
};

/** Pull on from the cursor until nothing more is left, at most `most` pulls. */
export const drain = async (
  data: HealthData,
  options: {
    readonly cursor?: string | undefined;
    readonly tuned?: Partial<Settings>;
    readonly first?: (sent: Sent, index: number) => Reply | undefined;
    readonly most?: number;
    readonly accounts?: readonly Account[];
  } = {}
) => {
  const outputs: PullOutput[] = [];
  const sent: Sent[] = [];
  let { cursor } = options;
  let more = true;
  for (let pulls = 0; more; pulls += 1) {
    assert.ok(pulls < (options.most ?? 400), "the pulls end");
    // oxlint-disable-next-line no-await-in-loop -- each pull goes on from the last one's cursor.
    const one = await pulled(
      data,
      cursor,
      options.tuned,
      options.first,
      options.accounts
    );
    outputs.push(one.output);
    sent.push(...one.sent);
    ({ cursor, more } = one.output);
  }
  return { cursor, outputs, sent };
};

export const ofKind = (records: readonly HealthRecord[], kind: string) =>
  records.filter((each) => "kind" in each && each.kind === kind);

/** The same, keeping every wide event the worker writes; `answer` may answer first. */
export const watched = (
  data: HealthData,
  tuned: Partial<Settings> = {},
  accounts: readonly Account[] = ONE,
  answer?: (sent: Sent) => Answer | undefined
) => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (asked: Sent) =>
      Effect.sync(() => {
        const sent = asSent(asked);
        return {
          account: sent.account ?? "personal",
          content_type: "application/json",
          headers: {},
          labels: [],
          ...(answer?.(sent) ??
            answerHealth(data, sent) ?? { body: {}, status: 404 }),
        };
      })
    )
  );
  const layer = Layer.mergeAll(tunedWith(tuned, accounts), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    events,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
  };
};
