// What goes with an account beside its sign-in, asked of the workers of its services while the
// person decides whether to remove it. Nothing here holds a removal up: a worker that does not
// answer in time only leaves the answer incomplete. The numbers are the workers', the words those
// of the services' descriptions, checked when they were registered.
import { Effect, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { findAccount, onOf, services, suiteOfAccounts } from "./accounts.ts";
import { accountRemovalCosts } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { removalCosts } from "./removal-costs.ts";
import { ownerOf } from "./service-owners.ts";

type Kinds = NonNullable<Service["removal_costs"]>;

/** How long a worker may take, inside the 3 seconds the dialog waits for all of it. */
const WITHIN = "2 seconds";

/** The sentences for what a worker counted above zero; none when it did not count every kind. */
const said = (kinds: Kinds, counts: Readonly<Record<string, number>>) => {
  const says: string[] = [];
  for (const { id, one, several } of kinds) {
    const count = counts[id];
    if (count === undefined) {
      return Option.none();
    }
    if (count > 0) {
      says.push(count === 1 ? one : several.replace("{count}", String(count)));
    }
  }
  return Option.some(says);
};

export const accountRemovalCostsLive = implement(accountRemovalCosts, (input) =>
  Effect.gen(function* accountRemovalCostsHandler() {
    const { service, suite } = yield* suiteOfAccounts(input.service);
    const record = yield* findAccount(suite, input.account, service.id);
    const { account_id } = record;
    const on = onOf(record);
    // One worker may have several services on the account: it is asked once.
    const asked = new Map<string, Kinds>();
    let complete = true;
    for (const { id, removal_costs: kinds } of yield* services.list) {
      if (kinds !== undefined && Object.hasOwn(on, id)) {
        const owner = yield* ownerOf(id);
        if (Option.isSome(owner)) {
          asked.set(owner.value, [...(asked.get(owner.value) ?? []), ...kinds]);
        } else {
          complete = false;
        }
      }
    }
    const answers = yield* Effect.all(
      [...asked].map(([worker, kinds]) =>
        account_id === undefined
          ? Effect.succeedNone
          : call(
              removalCosts(worker),
              { account_id },
              { timeout: WITHIN }
            ).pipe(
              Effect.option,
              Effect.map(Option.flatMap(({ counts }) => said(kinds, counts)))
            )
      ),
      { concurrency: "unbounded" }
    );
    const says = answers.flatMap(Option.getOrElse((): string[] => []));
    complete &&= answers.every(Option.isSome);
    (yield* EvlogLogger).set({
      connect: {
        removal_costs: { asked: asked.size, complete, said: says.length },
        service: suite,
      },
    });
    return { complete, says };
  })
);
