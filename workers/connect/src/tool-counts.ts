/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// How many tool calls went out: per service, account and tool, for the service's own day, as the
// service counts them (api.tools.day). Numbers only, under the account's id, never its name. They are
// kept in iii's state worker, one record a service, so a restart loses nothing; the next day's
// first call replaces the record. The count is connect's own: calls made with the same app
// elsewhere are not in it.
import {
  Clock,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
} from "effect";
import { saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { collection } from "./records.ts";
import type { ToolDay } from "./service-tools.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Kept = Schema.Struct({
  /** By the account's id, then the tool's name. */
  accounts: Schema.Record(Schema.String, Schema.Record(Schema.String, Count)),
  /** The service's own date, such as 2026-12-24. */
  day: Schema.String,
});
type Kept = typeof Kept.Type;

const kept = collection("connect.tool-calls", Kept);

/** The service's date now, and when its next day starts, as an ISO time. */
export const dayAt = (now: number, day: ToolDay | undefined) => {
  const local = DateTime.makeZonedUnsafe(now, {
    timeZone: day?.time_zone ?? "UTC",
  });
  return {
    date: DateTime.formatIsoDate(local),
    renewsAt: DateTime.formatIso(
      local.pipe(DateTime.startOf("day"), DateTime.add({ days: 1 }))
    ),
  };
};

/** How many of the day's calls one call of a tool counts as. */
export const costOf = (service: Service, tool: string): number => {
  const counts = service.api.tools?.day?.counts;
  return counts !== undefined && Object.hasOwn(counts, tool)
    ? (counts[tool] ?? 1)
    : 1;
};

const totalOf = ({ accounts }: Pick<Kept, "accounts">): number =>
  Object.values(accounts)
    .flatMap((tools) => Object.values(tools))
    .reduce((sum, count) => sum + count, 0);

const plus = (
  record: Kept,
  account: string,
  tool: string,
  count: number
): Kept => {
  const tools = record.accounts[account] ?? {};
  return {
    ...record,
    accounts: {
      ...record.accounts,
      [account]: { ...tools, [tool]: (tools[tool] ?? 0) + count },
    },
  };
};

/** Two counts of one day, added up. */
const joined = (a: Kept, b: Kept): Kept => {
  let sum = a;
  for (const [account, tools] of Object.entries(b.accounts)) {
    for (const [tool, count] of Object.entries(tools)) {
      sum = plus(sum, account, tool, count);
    }
  }
  return sum;
};

/** What a service was asked today. */
export interface Counted {
  readonly accounts: Kept["accounts"];
  readonly date: string;
  readonly renewsAt: string;
  /** All its accounts together, which is how a service limits an app. */
  readonly total: number;
}

export class ToolCounts extends Context.Service<
  ToolCounts,
  {
    /** Reserve one call, or return when the service has room again. */
    readonly add: (
      service: Service,
      record: Pick<AccountRecord, "account_id">,
      tool: string
    ) => Effect.Effect<string | undefined>;
    readonly today: (service: Service) => Effect.Effect<Counted>;
  }
>()("connect/ToolCounts") {}

/** An account from before accounts had ids: counted, under no name. */
const NO_ID = "unknown";

/** How long a call waits for what was counted before a restart. */
const READ_WITHIN = "2 seconds";
/** How long after a write that failed it is tried again. */
const WRITE_AGAIN = "30 seconds";

export const toolCountsLive = Layer.effect(
  ToolCounts,
  Effect.gen(function* toolCounts() {
    const context = yield* Effect.context<IIIWorker>();
    const scope = yield* Effect.scope;
    // What this process counted, joined with what was stored once that was read.
    const counted = new Map<string, Kept>();
    const read = new Set<string>();
    const changed = yield* Queue.unbounded<string>();

    /** Today's record of a service: another day's is over, here and in the store. */
    const current = (id: string, date: string): Kept => {
      const held = counted.get(id);
      return held?.day === date ? held : { accounts: {}, day: date };
    };

    // The store is read once a service. Until that went through nothing is written over it, and
    // what is counted meanwhile is added to what it holds.
    const load = Effect.fnUntraced(function* load(id: string, date: string) {
      if (read.has(id)) {
        return;
      }
      const stored = yield* kept.get(id);
      if (read.has(id)) {
        return;
      }
      read.add(id);
      // The read may have taken until after midnight: what was counted since has the newer day.
      const day = counted.get(id)?.day ?? date;
      if (stored._tag === "Some" && stored.value.day === day) {
        counted.set(id, joined(stored.value, current(id, day)));
      }
    });

    const quietly = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      effect.pipe(
        Effect.timeout(READ_WITHIN),
        saidOnce("The counts of tool calls in iii's state worker"),
        Effect.provide(context)
      );

    const save = (id: string) =>
      Effect.suspend(() => {
        const held = counted.get(id);
        return held === undefined
          ? Effect.void
          : load(id, held.day).pipe(
              Effect.andThen(
                Effect.suspend(() => kept.set(id, counted.get(id) ?? held))
              )
            );
      });

    // Written behind the calls, so a slow store holds none of them up.
    // One that failed is tried again, once at a time a service, with whatever was counted by then.
    const waiting = new Set<string>();
    const tryAgain = (id: string) =>
      Effect.suspend(() => {
        if (waiting.has(id)) {
          return Effect.void;
        }
        waiting.add(id);
        return Effect.sleep(WRITE_AGAIN).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              waiting.delete(id);
              return Queue.offer(changed, id);
            })
          ),
          Effect.forkIn(scope),
          Effect.asVoid
        );
      });
    yield* Queue.take(changed).pipe(
      Effect.flatMap((id) =>
        quietly(save(id)).pipe(
          Effect.flatMap((saved) =>
            Option.isNone(saved) ? tryAgain(id) : Effect.void
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );

    return ToolCounts.of({
      add: (service, { account_id: account = NO_ID }, tool) =>
        Effect.gen(function* add() {
          const day = service.api.tools?.day;
          const { date, renewsAt } = dayAt(yield* Clock.currentTimeMillis, day);
          // Another call can spend the last place while this one waits for an answer.
          // Check and add together, including on a second attempt after renewal.
          const record = current(service.id, date);
          const cost = costOf(service, tool);
          if (day?.most !== undefined && totalOf(record) + cost > day.most) {
            return renewsAt;
          }
          counted.set(service.id, plus(record, account, tool, cost));
          return yield* Queue.offer(changed, service.id).pipe(
            Effect.as(undefined)
          );
        }),
      today: (service) =>
        Effect.gen(function* today() {
          const { date, renewsAt } = dayAt(
            yield* Clock.currentTimeMillis,
            service.api.tools?.day
          );
          yield* quietly(load(service.id, date));
          const { accounts } = current(service.id, date);
          return { accounts, date, renewsAt, total: totalOf({ accounts }) };
        }),
    });
  })
);
