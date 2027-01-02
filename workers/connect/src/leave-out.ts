// What the person takes out of what an account may do: kept as their choice, and off from now on
// where it was on. Connect refuses the next request of a service that is off (credentials.ts), and
// takes back what it had handed on for it.
import { Effect } from "effect";
import { EvlogLogger, implement, raise } from "iii-effect";

import {
  accountAt,
  accountsOfApp,
  onOf,
  publicAccount,
  sameAccount,
  samePerson,
  services,
  suiteOf,
  suiteOfAccounts,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { dropAgents } from "./agents-account.ts";
import { apartOf, appSuite, isForAgents } from "./apart.ts";
import { oneInApp } from "./app-lock.ts";
import { keepChoice } from "./choice-on-remove.ts";
import { checksFinished, leaveOutServices } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { removeHeld, resolveAccount, takeBackHandedOn } from "./functions.ts";
import { tellWentBack } from "./notices.ts";
import { seeingOwn } from "./own-services.ts";
import { say, suiteNameOf } from "./said.ts";
import {
  keptOut,
  notLeftOut,
  notWithheld,
  rechosen,
} from "./service-choice.ts";
import { askedBy, noteToolsOff } from "./tools-off.ts";
import { changingAccount } from "./web-links.ts";

type Input = typeof leaveOutServices.input.Type;

/** Keeps the choice, and turns off what it leaves out that is on: what went off, and of whom. */
const leavingOut = Effect.fnUntraced(function* leavingOut(
  input: Input,
  listed: readonly Service[]
) {
  const { name, record, service, suite } = yield* resolveAccount(input);
  // One list on the page holds the suites kept apart from this one too.
  const members = new Set(
    listed.flatMap((member) =>
      appSuite(suiteOf(member)) === appSuite(suite) ? [member.id] : []
    )
  );
  const leftOut = input.left_out.filter((id) => members.has(id));
  // No longer left out: the person was shown it as left out here, and took it off the list.
  const dropped = (record.left_out ?? []).filter(
    (id) => members.has(id) && !leftOut.includes(id)
  );
  const staysOn = (of: AccountRecord) =>
    Object.entries(onOf(of)).filter(([id]) => !leftOut.includes(id));
  const goesOff = (of: AccountRecord) =>
    Object.keys(onOf(of)).filter((id) => leftOut.includes(id));
  const off = goesOff(record);
  if (off.length > 0 && staysOn(record).length === 0) {
    return yield* signInFailed(
      "not_set_up",
      say("functions.nothing-on", { suite: suiteNameOf(service) })
    );
  }
  const others = (yield* accountsOfApp(suite)).filter(
    (other) => other.service !== suite && samePerson(other, record)
  );
  // Their other accounts say it no longer either, or one that goes would hand it back, now or at a
  // later save. Before this account forgets it: where that fails, pressing again still finds it.
  if (dropped.length > 0) {
    for (const other of others) {
      yield* updateAccount(other, (current) =>
        sameAccount(current, other) ? notLeftOut(current, dropped) : current
      );
    }
  }
  const beside = others.map((other) => notLeftOut(other, dropped));
  // The same person's sign-ins kept apart from this one. One with nothing left on goes whole: its
  // grant is for nothing else.
  const apart = beside.filter(
    (other) =>
      apartOf(other.service)?.with === suite && goesOff(other).length > 0
  );
  const turnedOff = [...off, ...apart.flatMap(goesOff)];
  // Kept before anything goes off elsewhere: where that fails, pressing again still finds it on, and
  // counts as taken out now. Leaving out a service the provider withheld settles it.
  yield* updateAccount(record, (current) => {
    const on = staysOn(current);
    return rechosen(
      off.length === 0 ? current : { ...current, on: Object.fromEntries(on) },
      {
        asked: [],
        leftOut: keptOut(current, leftOut, [...members]),
        on: on.map(([id]) => id),
        turnedOff,
      }
    );
  });
  for (const other of apart) {
    if (isForAgents(other.service)) {
      yield* dropAgents(other);
      continue;
    }
    yield* staysOn(other).length === 0
      ? Effect.andThen(
          // What was left out there outlives it, as at a removal.
          keepChoice(other),
          removeHeld(
            { account: other.account, service: other.service },
            Effect.void
          )
        )
      : updateAccount(other, (current) => ({
          ...current,
          on: Object.fromEntries(staysOn(current)),
        }));
  }
  // Nor does any other account of theirs say it still. Their suites' locks are not all held: one may
  // have been removed meanwhile, and its name given to another account.
  for (const other of beside) {
    yield* updateAccount(other, (current) =>
      sameAccount(current, other) ? notWithheld(current, leftOut) : current
    );
  }
  // Read before a rename that waits can have its turn.
  const kept = yield* accountAt(suite, record.account);
  return {
    back: yield* noteToolsOff(kept, yield* askedBy),
    kept,
    leftOut,
    name,
    suite,
    turnedOff,
  };
});

/**
 * Alone among all that changes these accounts, so what was read is still so when it is written: a
 * sign-in that finishes, another window that takes out the rest, a rename or a removal. The lock of
 * each suite comes before the app's, as at a rename, or two of them would wait for each other.
 */
const leavingOutAlone = Effect.fnUntraced(function* leavingOutAlone(
  input: Input,
  listed: readonly Service[]
) {
  const { suite } = yield* suiteOfAccounts(input.service);
  const apart = new Set(
    listed.flatMap((member) =>
      apartOf(suiteOf(member))?.with === suite ? [suiteOf(member)] : []
    )
  );
  let guarded = leavingOut(input, listed).pipe(oneInApp(suite));
  for (const other of apart) {
    guarded = guarded.pipe(changingAccount(other));
  }
  return yield* guarded.pipe(changingAccount(input.service));
});

export const leaveOutServicesLive = implement(leaveOutServices, (input) =>
  Effect.gen(function* leaveOutServicesHandler() {
    const listed = yield* services.list;
    const { back, kept, leftOut, name, suite, turnedOff } =
      yield* leavingOutAlone(
        input,
        listed
        // One kept apart may be gone already: pressing again would find nothing of it to take back.
      ).pipe(Effect.onError(() => takeBackHandedOn));
    if (back !== undefined) {
      yield* tellWentBack(kept, name, back);
    }
    if (turnedOff.length > 0) {
      yield* takeBackHandedOn;
      // The other windows it is open in read the accounts again.
      yield* raise(checksFinished, {}).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Open Connections pages were not told", error)
        )
      );
    }
    const log = yield* EvlogLogger;
    log.set({
      connect: { left_out: leftOut, suite, turned_off: turnedOff },
    });
    return yield* publicAccount(kept);
    // The page's alone, whose list has connect's own service too.
  }).pipe(seeingOwn)
);
