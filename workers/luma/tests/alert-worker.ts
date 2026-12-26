// The production observer on an in-memory state worker. testLayer registers observers but
// does not fire them, so deliver the same envelope and observer id as the engine.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  call,
  CallFailed,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import {
  notify,
  NowhereToTell,
  NotificationLinkRefused,
} from "notify/contracts";

import { alert, onChange } from "../src/contracts.ts";
import type { Change, Seen } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { SCOPE } from "../src/record.ts";
import { settings } from "../src/settings.ts";
import type { Alerts } from "../src/settings.ts";

export const club = { kind: "calendar", id: "cal-Club" } as const;
export const hall = { kind: "calendar", id: "cal-Hall" } as const;
export const city = { kind: "calendar", id: "discplace-City" } as const;
export const event: Seen = {
  id: "evt-Example",
  name: "Practical AI",
  place: "Main Hall",
  start_at: "1970-01-03T12:00:00.000Z",
  end_at: null,
  registration_open: null,
  spots_remaining: null,
  url: null,
  waitlist: null,
};
export const added = (patch: Partial<Seen> = {}): Change => ({
  kind: "event.added",
  event: { ...event, ...patch },
  before: null,
  fields: [],
  guest: null,
  guest_before: null,
  account: null,
  seen_at: "1970-01-01T00:00:00.000Z",
  source: club,
});
export const deliver = (input: Change) =>
  call(
    alert,
    { input },
    { metadata: { __test_observer: "luma-public-alerts" } }
  );

const slot = { scope: "luma.alerts", key: "history" };
const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
const stored = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      status: Schema.String,
      at: Schema.NullOr(Schema.Finite),
    })
  )
);

export const enabled = { on: true, interests: ["ai"] };

/** How the stand-ins answer, changed by each test as it goes. */
interface Mode {
  claimed: boolean;
  durable: boolean;
  loseReply: boolean;
  /** notify delivered nothing: no own chat, not installed, or the engine did not say who called. */
  refuse: "invalid" | "nowhere" | "not_found" | "unsaid" | undefined;
  afterRead: () => Effect.Effect<void>;
  afterSwap: () => void;
}
export const worker = (alerts: Partial<Alerts> = enabled) => {
  const state = memoryState();
  state("state::set", {
    scope: SCOPE,
    key: "watches",
    value: JSON.stringify(
      [club, hall, city].map((source) => ({
        ...source,
        added_at: "1970-01-01",
        note: null,
      }))
    ),
  });
  const notices: (typeof notify.input.Type)[] = [];
  const calls: string[] = [];
  const events: unknown[] = [];
  const current = { ...Schema.decodeUnknownSync(settings.schema)({ alerts }) };
  const mode: Mode = {
    claimed: false,
    durable: true,
    loseReply: false,
    refuse: undefined,
    afterRead: (): Effect.Effect<void> => Effect.void,
    afterSwap: (): void => undefined,
  };
  const standIn = serve(
    implement(notify, (input) => {
      if (mode.refuse === "invalid") {
        return Effect.fail(new NotificationLinkRefused({}));
      }
      if (mode.refuse === "nowhere") {
        return Effect.fail(new NowhereToTell({ reason: "no own chat" }));
      }
      notices.push(input);
      return Effect.succeed({ chat: "own", message: "one" });
    })
  );
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          Layer.merge(functions, standIn).pipe(
            Layer.provide([
              settings.of(current),
              keyValueStore({ scope: SCOPE }),
            ]),
            Layer.provideMerge(
              testLayer({
                name: "luma",
                onObserve: ({ source, target, options }) => {
                  if (source.function_id === onChange.id) {
                    assert.equal(target, alert.id);
                    assert.deepEqual(source.capture, ["input"]);
                    assert.equal(options.id, "luma-public-alerts");
                    calls.push("observing");
                  }
                },
                onEvent: (wide) => {
                  events.push(wide);
                },
                state: (id, payload) => {
                  if (id === "state::claim-namespace") {
                    mode.claimed = true;
                    return { value: { claimed: true } };
                  }
                  if (id.startsWith("luma::state::") && !mode.claimed) {
                    return;
                  }
                  const response = state(
                    id.replace(/^luma::state::/u, "state::"),
                    payload
                  );
                  if (
                    id === "luma::state::compare-and-set" &&
                    response !== undefined
                  ) {
                    assert.equal(
                      Schema.decodeUnknownSync(
                        Schema.Struct({ durable: Schema.Boolean })
                      )(payload).durable,
                      true
                    );
                    mode.afterSwap();
                    return {
                      value: {
                        ...swapped(response.value),
                        durable: mode.durable,
                      },
                    };
                  }
                  return response;
                },
                intercept: ({ functionId }, proceed) => {
                  calls.push(functionId);
                  if (functionId === "luma::state::get") {
                    return proceed.pipe(Effect.tap(() => mode.afterRead()));
                  }
                  if (functionId === notify.id && mode.refuse === "not_found") {
                    return Effect.fail(
                      new CallFailed({
                        code: "function_not_found",
                        functionId,
                        message: "not installed",
                      })
                    );
                  }
                  if (functionId === notify.id && mode.refuse === "unsaid") {
                    return Effect.fail(
                      new CallFailed({
                        code: "caller_unanswered",
                        functionId,
                        message: "the engine did not say who called",
                      })
                    );
                  }
                  if (functionId === notify.id && mode.loseReply) {
                    return proceed.pipe(
                      Effect.andThen(
                        Effect.fail(
                          new CallFailed({
                            code: "TIMEOUT",
                            functionId,
                            message: "Lost reply",
                          })
                        )
                      )
                    );
                  }
                  return proceed;
                },
              })
            ),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return {
    run,
    calls,
    current,
    notices,
    events,
    mode,
    history: () => stored(state("state::get", slot)?.value ?? []),
    /** Puts receipts in the history as the state worker keeps them. */
    seed: (rows: readonly unknown[]) => {
      mode.claimed = true;
      state("state::set", { ...slot, value: rows });
    },
  };
};
