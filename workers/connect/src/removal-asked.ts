// What goes with an account beside its sign-in, asked of the workers of its suite's services while
// the person decides whether to remove it: of a service that is off as well, since its worker may
// still keep what was planned while it was on. Nothing here holds a removal up: what connect knows
// it could not find out leaves the answer incomplete. What a worker cannot count and does not say
// so of, such as a record it cannot read, goes unsaid. The numbers are the workers', the words
// those of the services' descriptions, checked when they were registered.
import { Effect, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  findAccount,
  onOf,
  services,
  suiteOf,
  suiteOfAccounts,
} from "./accounts.ts";
import { accountRemovalCosts } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { removalCosts } from "./removal-costs.ts";
import { ownerOf } from "./service-owners.ts";

type Kinds = NonNullable<Service["removal_costs"]>;

/** How long a worker may take, inside the 3 seconds the dialog waits for all of it. */
const WITHIN = "2 seconds";

/** The sentences for what there is any of, and whether every kind was counted. */
const said = (kinds: Kinds, counts: Readonly<Record<string, number>>) => {
  const says: string[] = [];
  let complete = true;
  for (const { id, one, several } of kinds) {
    const count = counts[id];
    if (count === undefined) {
      complete = false;
    } else if (count > 0) {
      says.push(count === 1 ? one : several.replace("{count}", String(count)));
    }
  }
  return { complete, says };
};

export const accountRemovalCostsLive = implement(accountRemovalCosts, (input) =>
  Effect.gen(function* accountRemovalCostsHandler() {
    const { service, suite } = yield* suiteOfAccounts(input.service);
    const record = yield* findAccount(suite, input.account, service.id);
    const { account_id, connected_at } = record;
    const on = Object.keys(onOf(record));
    const registered = yield* services.list;
    // One that is on and described under another suite by now was used through this account too.
    const members = registered.filter(
      (each) => suiteOf(each) === suite || on.includes(each.id)
    );
    // One that is on and no longer described may keep something nobody can name.
    let complete = on.every((id) => members.some((member) => member.id === id));
    // A worker is asked once, and a kind it names for several of its services is said once.
    const asked = new Map<string, Kinds>();
    for (const { id, removal_costs: kinds } of members) {
      if (kinds !== undefined) {
        const owner = Option.getOrUndefined(yield* ownerOf(id));
        if (owner === undefined) {
          complete = false;
        } else {
          const named = asked.get(owner) ?? [];
          const more = kinds.filter(
            (kind) => !named.some((each) => each.id === kind.id)
          );
          asked.set(owner, [...named, ...more]);
        }
      }
    }
    const answers = yield* Effect.all(
      [...asked].map(([worker, kinds]) =>
        account_id === undefined
          ? Effect.succeed(said(kinds, {}))
          : call(
              removalCosts(worker),
              { account_id, connected_at },
              { timeout: WITHIN }
            ).pipe(
              Effect.map(({ counts }) => said(kinds, counts)),
              Effect.orElseSucceed(() => said(kinds, {}))
            )
      ),
      { concurrency: "unbounded" }
    );
    const says = answers.flatMap((answer) => answer.says);
    complete &&= answers.every((answer) => answer.complete);
    (yield* EvlogLogger).set({
      connect: {
        removal_costs: { asked: asked.size, complete, said: says.length },
        service: suite,
      },
    });
    return { complete, says };
  })
);
