// The person's choice of how agents reach an account's services, made on the Connections page.
import { Effect, Layer, Option } from "effect";
import {
  callerConnection,
  EvlogLogger,
  implement,
  knownCaller,
  serve,
} from "iii-effect";

import { now, services, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsSignInOf } from "./agents-account.ts";
import {
  chooseAgentsWay as keepAgentsWay,
  markWaySeen,
  mayNeedApi,
} from "./agents-way.ts";
import { agentsSuiteOf } from "./apart.ts";
import { agentsWaySeen, chooseAgentsWay } from "./contracts.ts";
import { copies, isFor } from "./declared-copy-records.ts";
import { deliveries, isAnother } from "./delivery-records.ts";
import { signInFailed } from "./failures.ts";
import { resolveAccount, takeBackHandedOn } from "./functions.ts";
import { tellWentBack } from "./notices.ts";
import { agentsOn } from "./own-services.ts";
import { rereadPages } from "./pages-reread.ts";
import { say, suiteNameOf } from "./said.ts";
import { changingAccount } from "./web-links.ts";

const sameAccountAsShown = Effect.fnUntraced(function* sameAccountAsShown(
  input: Pick<
    typeof chooseAgentsWay.input.Type,
    "account" | "account_id" | "service"
  >
) {
  const found = yield* resolveAccount(input);
  if (found.record.account_id !== input.account_id) {
    return yield* signInFailed("wrong_person", say("accounts.agents-changed"));
  }
  return found;
});

const choosing = Effect.fnUntraced(function* choosing(
  input: typeof chooseAgentsWay.input.Type
) {
  const { name, record, suite } = yield* sameAccountAsShown(input);
  const said = suiteNameOf({ id: suite });
  if (
    agentsSuiteOf(suite) === undefined ||
    (input.agents_use === "tools" && !(yield* agentsOn))
  ) {
    return yield* signInFailed(
      "not_set_up",
      say("accounts.no-agents-tools", { suite: said })
    );
  }
  const { agents_after_untick, agents_use, without_tool } = input;
  const way = { agents_after_untick, agents_use, without_tool };
  // Otherwise every call of an agent's would ask for a sign-in nobody was told about.
  if (
    way.agents_use === "tools" &&
    (yield* agentsSignInOf(record))?.status !== "connected"
  ) {
    return yield* signInFailed(
      "not_set_up",
      say("accounts.agents-sign-in-first", { suite: said })
    );
  }
  const by =
    (yield* knownCaller).name ?? (yield* callerConnection) ?? "connect";
  const back = yield* keepAgentsWay(
    { account_id: input.account_id, service: suite },
    way,
    yield* now,
    by
  );
  const log = yield* EvlogLogger;
  log.set({ connect: { agents_way: way, suite } });
  return { back, name, record, way };
});

// Count outstanding records, including a write that may have reached the store.
// If one kind cannot be counted, the other count is still useful.
const copiesLeft = (record: AccountRecord) =>
  Effect.gen(function* countCopies() {
    const kept = yield* copies.whole;
    if (Option.isNone(kept)) {
      return null;
    }
    let count = 0;
    for (const copy of kept.value) {
      for (const value of [copy, copy.writing]) {
        if (value === undefined || !isFor(value, record)) {
          continue;
        }
        if (value.holder?.account_id === undefined) {
          const service = yield* services.get(copy.service);
          if (Option.isNone(service)) {
            return null;
          }
          if (suiteOf(service.value) !== record.service) {
            continue;
          }
        }
        count += 1;
        break;
      }
    }
    return count;
  }).pipe(Effect.catchCause(() => Effect.succeed(null)));

const deliveriesLeft = (record: AccountRecord) =>
  deliveries.whole.pipe(
    Effect.map((kept) =>
      Option.isNone(kept)
        ? null
        : kept.value.filter(
            (each) =>
              each.suite === record.service &&
              (each.account_id !== undefined ||
                each.account === record.account) &&
              !isAnother(Option.some(record), each)
          ).length
    ),
    Effect.catchCause(() => Effect.succeed(null))
  );

export const chooseAgentsWayLive = implement(chooseAgentsWay, (input) =>
  Effect.gen(function* choose() {
    const { back, name, record, way } = yield* choosing(input).pipe(
      changingAccount(input.service)
    );
    yield* rereadPages;
    if (back !== undefined) {
      yield* tellWentBack(record, name, back);
    }
    if (way.agents_use === "api") {
      return { ...way, still_out: { copies: 0, deliveries: 0 } };
    }
    yield* takeBackHandedOn;
    const still_out = {
      copies: yield* copiesLeft(record),
      deliveries: yield* deliveriesLeft(record),
    };
    return { ...way, still_out };
  })
);

export const agentsWaySeenLive = implement(agentsWaySeen, (input) =>
  Effect.gen(function* seen() {
    const { suite } = yield* sameAccountAsShown(input);
    yield* markWaySeen(input.account_id, suite, input.at);
    yield* rereadPages;
    return {};
  }).pipe(changingAccount(input.service))
);

export const agentsWayLayer = Layer.unwrap(
  Effect.gen(function* atStart() {
    return (yield* agentsOn) || (yield* mayNeedApi)
      ? serve(chooseAgentsWayLive, agentsWaySeenLive)
      : Layer.empty;
  })
);
