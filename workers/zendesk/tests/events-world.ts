// The event on a test worker: accounts as connect lists them, each with tickets in memory, and what
// was raised, asked and logged. It lives through a test, so one look goes on from the last.
import { request } from "connect/contracts";
import { AnswerTooLarge } from "connect/service";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Clock, Duration, Effect, Layer, ManagedRuntime, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  configChangeId,
  defineFunction,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { TicketChanged, ticketChanged } from "../src/contracts.ts";
import { events, ticketEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { fakeClock, fakeTickets } from "./fake-tickets.ts";
import type { FakeTickets } from "./fake-tickets.ts";
import { SETTINGS } from "./harness.ts";

const LONGEST_PAUSE = 900;
/** The worker's own hook on its settings. */
const onConfigChange = defineFunction({
  description: "Re-reads the settings.",
  id: configChangeId("zendesk"),
  input: Schema.Struct({}),
  output: Schema.Struct({ changed: Schema.Array(Schema.String) }),
});
const eventIn = Schema.decodeUnknownSync(TicketChanged);

export interface StateCall {
  readonly functionId: string;
  readonly key: string;
  readonly scope: string;
}
export interface StateHold {
  readonly after?: () => Promise<void>;
  readonly before?: () => Promise<void>;
  readonly fails?: boolean;
}
const slotIn = Schema.decodeUnknownSync(
  Schema.Struct({
    key: Schema.optionalKey(Schema.String),
    scope: Schema.String,
  })
);
const atOnce = async () => {
  await Promise.resolve();
};
/** A call to state as the test holds it up. */
const held = (
  { after = atOnce, before = atOnce, fails = false }: StateHold,
  functionId: string,
  proceed: Effect.Effect<unknown, CallFailed>
) =>
  Effect.promise(before).pipe(
    Effect.andThen(
      fails
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "state is away",
            })
          )
        : proceed
    ),
    Effect.tap(() => Effect.promise(after))
  );

export interface WorldOptions {
  /** Whether Zendesk puts the metrics beside the tickets, as it does unless said, or inside. */
  readonly beside?: boolean;
  readonly eventAccounts?: readonly string[];
  /** The event and its poll alone, with nothing that turns observers away: its poll's own guard. */
  readonly hookless?: boolean;
  /** In place of Zendesk's own answer; undefined for that one. */
  readonly instead?: (sent: Sent, own: Answer) => Answer | undefined;
  /** Whether a raise is lost on its way to the engine. */
  readonly loses?: (event: TicketChanged) => boolean;
  /** What happens while Zendesk is being asked, before it answers. */
  readonly meanwhile?: (sent: Sent) => Promise<void>;
  /** What a call to iii's state waits for before it is done, or after, and whether it then fails. */
  readonly onState?: (asked: StateCall) => StateHold | undefined;
  /** How many of the worker's own long waits pass at once: its clock's, and those between retries. */
  readonly rings?: number;
  /** iii's state, to share between a worker and its restart; one of its own otherwise. */
  readonly state?: ReturnType<typeof memoryState>;
  /**
   * What the configuration worker holds, read again at each change, in place of fixed settings with
   * the event on; undefined while that worker is away.
   */
  readonly stored?: () => Readonly<Record<string, boolean>> | undefined;
  /** How long a request takes by this machine's clock, in milliseconds; none at all otherwise. */
  readonly takes?: number;
  /** Whether an answer is more than connect hands on. */
  readonly tooLarge?: (sent: Sent) => boolean;
}

export const eventsWorld = (options: WorldOptions = {}) => {
  const clock = fakeClock();
  const connected = connectAccounts("zendesk");
  const zendesks = new Map<string, FakeTickets>();
  const sent: Sent[] = [];
  const raised: TicketChanged[] = [];
  const logged: WideEvent[] = [];
  const state = options.state ?? memoryState();
  // Every call to iii's state, with all it was given to keep.
  const stateCalls: string[] = [];
  let rings = options.rings ?? 0;
  let ahead = 0;
  // Who waits long, until the test lets the time pass.
  const waiting: (() => void)[] = [];

  // The pauses between requests pass at once; the worker's own clocks, which wait longer, never
  // ring, so only the test looks.
  const quick = Layer.effect(
    Clock.Clock,
    Effect.gen(function* quickPauses() {
      const real = yield* Clock.Clock;
      return {
        currentTimeMillis: Effect.sync(
          () => real.currentTimeMillisUnsafe() + ahead
        ),
        currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe() + ahead,
        currentTimeNanos: real.currentTimeNanos,
        currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
        monotonicTimeNanos: real.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
        sleep: (duration: Parameters<Clock.Clock["sleep"]>[0]) => {
          if (Duration.toMillis(duration) > LONGEST_PAUSE) {
            rings -= 1;
            return rings < 0
              ? Effect.callback<undefined>((resume) => {
                  waiting.push(() => {
                    resume(Effect.undefined);
                  });
                })
              : Effect.yieldNow;
          }
          return Effect.yieldNow;
        },
      };
    })
  );
  const connect = serve(
    implement(request, (asked) =>
      Effect.suspend(() => {
        const input = asSent(asked);
        const { account = "" } = input;
        sent.push(input);
        ahead += options.takes ?? 0;
        if (options.tooLarge?.(input) === true) {
          return Effect.fail(
            new AnswerTooLarge({ bytes: 2, most: 1, service: "Zendesk" })
          );
        }
        const answer = Effect.sync(() => {
          const own = zendesks
            .get(account)
            ?.list(input.query, { beside: options.beside }) ?? {
            body: null,
            status: 404,
          };
          return {
            account,
            labels: [],
            ...(options.instead?.(input, own) ?? own),
          };
        });
        return options.meanwhile === undefined
          ? answer
          : Effect.promise(async () => {
              await options.meanwhile?.(input);
            }).pipe(Effect.andThen(answer));
      })
    )
  );
  const served = options.hookless === true ? ticketEvents.layer : events;
  const layer = served.pipe(
    Layer.provide(
      options.stored === undefined
        ? settings.of({
            ...SETTINGS,
            eventAccounts: options.eventAccounts ?? [],
            reportTicketChanges: true,
          })
        : settings.layer
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(connected.layer),
    Layer.provideMerge(
      testLayer({
        intercept: (asked, proceed) => {
          if (asked.functionId.startsWith("state::")) {
            stateCalls.push(JSON.stringify([asked.functionId, asked.payload]));
            const { key = "", scope } = slotIn(asked.payload);
            const { functionId } = asked;
            const hold = options.onState?.({ functionId, key, scope });
            if (hold !== undefined) {
              return held(hold, functionId, proceed);
            }
          }
          if (asked.functionId === "configuration::ensure") {
            return Effect.succeed({ action: "preserved" });
          }
          if (asked.functionId === "configuration::get") {
            const value = options.stored?.();
            return value === undefined
              ? Effect.fail(
                  new CallFailed({
                    code: "function_not_found",
                    functionId: asked.functionId,
                    message: "the configuration worker is away",
                  })
                )
              : Effect.succeed({ id: "zendesk", value });
          }
          if (asked.functionId !== ticketChanged.id) {
            return proceed;
          }
          const event = eventIn(asked.payload);
          return options.loses?.(event) === true
            ? Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: asked.functionId,
                  message: "the raise was lost",
                })
              )
            : Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(event);
                })
              );
        },
        name: "zendesk",
        observed: () => true,
        onEvent: (event) => {
          logged.push(event);
        },
        state,
      })
    ),
    Layer.provideMerge(quick)
  );
  const runtime = ManagedRuntime.make(layer);
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  const look = async () => await run(call(ticketEvents.spec, {}));
  const kept = (account: string) =>
    ["", "#due"].map(
      (end) =>
        state("state::get", {
          key: `${ticketChanged.id}/${account}${end}`,
          scope: "changes",
        })?.value
    );
  return {
    /** Connects an account: the person `user` at a Zendesk of its own. */
    add: (account: string, user = account) => {
      const zendesk = fakeTickets(clock);
      zendesks.set(account, zendesk);
      connected.add(account);
      connected.change(account, { identity: { id: user, name: "ada" } });
      return zendesk;
    },
    clock,
    /** The configuration worker says that a setting changed. */
    configured: async () => {
      await run(call(onConfigChange, {}));
    },
    connected,
    dispose: async () => {
      await runtime.dispose();
    },
    /** Zendesk's time passes, and the worker looks. */
    later: async (seconds = 60) => {
      clock.pass(seconds);
      return await look();
    },
    kept,
    logs: () => eventText(logged),
    look,
    /** Looks until nothing is left to read or raise, `meanwhile` between them; how many it took. */
    lookOn: async (meanwhile?: () => void) => {
      for (let looks = 1; looks < 200; looks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { more } = await look();
        if (!more) {
          return looks;
        }
        meanwhile?.();
      }
      throw new Error("the looks never came to an end");
    },
    /** The long waits under way now are over. */
    ring: () => {
      for (const go of waiting.splice(0)) {
        go();
      }
    },
    run,
    sent,
    state,
    stateCalls,
    /** Takes what was raised since the last time. */
    take: () => raised.splice(0),
  };
};
