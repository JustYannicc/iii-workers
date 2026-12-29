// What goes with an account beside its sign-in, asked of the workers of its suite's services while
// the person decides whether to remove it: of a service that is off as well, since its worker may
// still keep what was planned while it was on. Or what ends when they only turn services off and
// the account stays: asked of those alone. Nothing here holds either up: what connect knows
// it could not find out leaves the answer incomplete. What a worker cannot count and does not say
// so of, such as a record it cannot read, goes unsaid. The numbers are the workers', the words
// those of the services' descriptions, checked when they were registered.
import { Effect, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  accountsOfApp,
  findAccount,
  onOf,
  samePerson,
  services,
  suiteOf,
  suiteOfAccounts,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { apartOf, appSuite } from "./apart.ts";
import { accountRemovalCosts } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { acceptedEntries } from "./declared-entries.ts";
import { passesOn } from "./declared-places.ts";
import { removalCosts } from "./removal-costs.ts";
import { say, suiteNameOf } from "./said.ts";
import { ownerOf } from "./service-owners.ts";

/** One kind of thing a worker counts, with the two sentences for it. */
interface Kind {
  readonly id: string;
  readonly one: string;
  readonly several: string;
}

/** A service, with the kinds its worker is asked about. */
interface Named {
  readonly id: string;
  readonly kinds: readonly Kind[];
}

/** How long a worker may take, inside the 3 seconds the dialog waits for all of it. */
const WITHIN = "2 seconds";

/** The sentences for what there is any of, and whether every kind was counted. */
const said = (
  kinds: readonly Kind[],
  counts: Readonly<Record<string, number>>
) => {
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

/** An account as its workers know it. */
interface About {
  readonly account_id: string;
  readonly connected_at: string;
}

/** A worker's numbers about one account; none when it gives no answer. */
const costsAt = (worker: string, about: About) =>
  call(removalCosts(worker), about, { timeout: WITHIN }).pipe(
    Effect.map(({ counts }) => counts),
    Effect.orElseSucceed(() => ({}))
  );

/** What the workers of these services answer about one account, each asked once and at once. */
export const askedAbout = Effect.fnUntraced(function* askedAbout(
  { account_id, connected_at }: AccountRecord,
  named: readonly Named[],
  numbersOf: typeof costsAt = costsAt
) {
  let complete = true;
  // A worker is asked once, and a kind it names for several of its services is said once.
  const asked = new Map<string, readonly Kind[]>();
  for (const { id, kinds } of named) {
    if (kinds.length > 0) {
      const owner = Option.getOrUndefined(yield* ownerOf(id));
      if (owner === undefined) {
        complete = false;
      } else {
        const before = asked.get(owner) ?? [];
        const more = kinds.filter(
          (kind) => !before.some((each) => each.id === kind.id)
        );
        asked.set(owner, [...before, ...more]);
      }
    }
  }
  const answers = yield* Effect.all(
    [...asked].map(([worker, kinds]) =>
      account_id === undefined
        ? Effect.succeed(said(kinds, {}))
        : numbersOf(worker, { account_id, connected_at }).pipe(
            Effect.map((counts) => said(kinds, counts))
          )
    ),
    { concurrency: "unbounded" }
  );
  return {
    asked: asked.size,
    complete: complete && answers.every((answer) => answer.complete),
    says: answers.flatMap((answer) => answer.says),
  };
});

/** The services whose workers may keep something about the account, on for it or not. */
export const membersOf = (
  record: AccountRecord,
  registered: readonly Service[]
) => {
  const on = Object.keys(onOf(record));
  // One that is on and described under another suite by now was used through this account too.
  return registered.filter(
    (each) => suiteOf(each) === record.service || on.includes(each.id)
  );
};

/** Whether a worker can still do something for the account through this service. */
export const canStillAsk = (record: AccountRecord, service: string) =>
  record.status === "connected" && Object.hasOwn(onOf(record), service);

/**
 * What ends with the account itself. A kind its worker ends properly first (`undone`) is said so
 * only where it will be asked to: not where the account cannot be asked any more, nor where it goes
 * because its last service was turned off (leave-out.ts), which asks nobody first.
 */
const askedOfRemoval = (
  record: AccountRecord,
  registered: readonly Service[],
  asksFirst: boolean
) => {
  const on = Object.keys(onOf(record));
  const members = membersOf(record, registered);
  // One that is on and no longer described may keep something nobody can name.
  const known = on.every((id) => members.some((member) => member.id === id));
  return askedAbout(
    record,
    members.map(({ id, removal_costs: kinds = [] }) => ({
      id,
      kinds:
        asksFirst && canStillAsk(record, id)
          ? kinds
          : kinds.map((kind) => ({ ...kind, ...kind.undone })),
    }))
  ).pipe(
    Effect.map((answer) => ({ ...answer, complete: answer.complete && known }))
  );
};

/** What ends when these services go off and the account stays: of those that are on for it. */
const askedOfOff = (record: AccountRecord, goingOff: readonly Service[]) =>
  askedAbout(
    record,
    goingOff.flatMap(({ id, removal_costs: kinds = [] }) =>
      Object.hasOwn(onOf(record), id)
        ? [
            {
              id,
              kinds: kinds.flatMap(({ id: kind, off }) =>
                off === undefined ? [] : [{ ...off, id: kind }]
              ),
            },
          ]
        : []
    )
  );

/**
 * One question for each account that has any of these services on, as leave-out.ts turns them off:
 * the account itself, and the same person's sign-ins kept apart from it. One of those with nothing
 * left on is removed, so what is asked is what its removal ends.
 */
const askedOfEach = Effect.fnUntraced(function* askedOfEach(
  record: AccountRecord,
  registered: readonly Service[],
  ids: readonly string[]
) {
  const goingOff = registered.filter(
    (each) =>
      ids.includes(each.id) &&
      appSuite(suiteOf(each)) === appSuite(record.service)
  );
  const questions = [askedOfOff(record, goingOff)];
  for (const other of yield* accountsOfApp(record.service)) {
    if (
      apartOf(other.service)?.with !== record.service ||
      !samePerson(other, record)
    ) {
      continue;
    }
    const on = Object.keys(onOf(other));
    const stays = on.filter((id) => !goingOff.some((each) => each.id === id));
    if (stays.length === on.length) {
      continue;
    }
    // Read by its name, as the account itself is: one from before ids gets its id.
    const apart = yield* findAccount(other.service, other.account);
    questions.push(
      stays.length === 0
        ? askedOfRemoval(apart, registered, false)
        : askedOfOff(apart, goingOff)
    );
  }
  return questions;
});

/** That the next account of the suite gets what reads this one's copy, where that goes by a number. */
const saidOfPlace = Effect.fnUntraced(function* saidOfPlace({
  account,
  service: suite,
}: AccountRecord) {
  for (const { entry, handover } of yield* acceptedEntries()) {
    const service = entry.description;
    if (
      suiteOf(service) === suite &&
      handover !== undefined &&
      (yield* passesOn(service, handover, account))
    ) {
      return [
        say("declared.passes-on", { service: suiteNameOf(service) }).text,
      ];
    }
  }
  return [];
});

export const accountRemovalCostsLive = implement(accountRemovalCosts, (input) =>
  Effect.gen(function* accountRemovalCostsHandler() {
    const { service, suite } = yield* suiteOfAccounts(input.service);
    const record = yield* findAccount(suite, input.account, service.id);
    const registered = yield* services.list;
    const answers = yield* Effect.all(
      input.turning_off === undefined
        ? [askedOfRemoval(record, registered, true)]
        : yield* askedOfEach(record, registered, input.turning_off),
      { concurrency: "unbounded" }
    );
    const says = [
      ...answers.flatMap((answer) => answer.says),
      ...(input.turning_off === undefined ? yield* saidOfPlace(record) : []),
    ];
    const complete = answers.every((answer) => answer.complete);
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        removal_costs: {
          asked: answers.reduce((sum, { asked }) => sum + asked, 0),
          complete,
          said: says.length,
        },
        service: suite,
      },
    });
    if (input.turning_off !== undefined) {
      log.set({ connect: { turning_off: input.turning_off } });
    }
    return { complete, says };
  })
);

const hasCosts = ({ removal_costs: kinds = [] }: Service) => kinds.length > 0;

/**
 * Whether the page asks before this service is turned off: it has words for being off, or it is
 * kept apart, where turning off the last one removes the sign-in, with what any of its suite's
 * services had planned.
 */
export const asksBeforeOff = (
  service: Service,
  registered: readonly Service[]
): boolean =>
  (service.removal_costs ?? []).some(({ off }) => off !== undefined) ||
  (apartOf(suiteOf(service)) !== undefined &&
    registered.some(
      (each) => suiteOf(each) === suiteOf(service) && hasCosts(each)
    ));
