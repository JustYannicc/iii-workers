// connect::inputs::ask: a service's own worker asks the person for an input before a request needs
// it, and says whom it is for (inputs-ahead.ts). One at a time for each input, for an hour: a second
// ask never takes the place of one the person may be answering just now.
import { Effect, Option } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { findService, modifyAccount, now, sameAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { askInput, NotOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { inputRefused, unavailable } from "./failures.ts";
import { resolveInput } from "./input-functions.ts";
import { dropLater, dropOfAnotherKey, dropPastHeld } from "./input-over.ts";
import { aheadOf, untilFrom, whyNotWhom, withAhead } from "./inputs-ahead.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { letGo } from "./inputs-kept.ts";
import { lookAtKey, underKey } from "./inputs-key.ts";
import type { KeySeen } from "./inputs-key.ts";
import {
  givenKey,
  keptValue,
  tellInput,
  withoutAsked,
  withoutGiven,
} from "./inputs.ts";
import { callerOwns } from "./owner-only.ts";
import { nameOf, say } from "./said.ts";
import { changingAccount } from "./web-links.ts";

type Asked = typeof askInput.input.Type;
type Answer = Types.Mutable<
  Pick<typeof askInput.output.Type, "for_id" | "status" | "until">
>;

/**
 * Whether the account says that it is given while no request could carry it: its secret is gone, is
 * no longer connect's alone, or is somebody else's. It is asked for anew then.
 */
const isLost = Effect.fnUntraced(function* isLost(
  service: Service,
  record: AccountRecord,
  name: string,
  whom: string | undefined,
  at: string
) {
  const key = givenKey(service.id, name);
  const ahead = aheadOf(record, key, at);
  const isGiven =
    whom === undefined
      ? (record.inputs ?? []).includes(key)
      : ahead?.given === true && ahead.for?.id === whom;
  if (!isGiven) {
    return false;
  }
  const { text } = yield* keptValue(service, record, name, whom).pipe(
    Effect.catchTag("TokenStoreFailed", () =>
      unavailable(service.id, say("input-functions.store-silent"))
    )
  );
  return text === undefined;
});

/** What an ask comes to: its answer, and the account as it is then, when that changes. */
interface Decided {
  readonly answer: Answer;
  readonly next?: AccountRecord;
}

const takenFor = (standing: Ahead): Answer => {
  const taken: Answer = { status: "taken", until: standing.until };
  if (standing.for !== undefined) {
    taken.for_id = standing.for.id;
  }
  return taken;
};

/** A new ask, for an hour from now; one for one person is for the key the account has. */
const newAsk = (
  key: string,
  at: string,
  whom: Ahead["for"],
  seen: KeySeen | undefined,
  isRefused: boolean
): Ahead => {
  const ahead: Types.Mutable<Ahead> = { input: key, until: untilFrom(at) };
  if (whom !== undefined) {
    ahead.for = whom;
  }
  if (isRefused) {
    ahead.refused = true;
  }
  return seen === undefined ? ahead : underKey(ahead, seen);
};

/** What asking for an input comes to, by what the account says of it now. */
const decide = (
  current: AccountRecord,
  asked: {
    readonly at: string;
    readonly isForOne: boolean;
    /** One that lasts stays when the service refused it, so only then is another asked for. */
    readonly isLasting: boolean;
    readonly isLost: boolean;
    readonly isRefused: boolean;
    readonly key: string;
    /** The key, looked at only for one person. */
    readonly seen: KeySeen | undefined;
    readonly whom: Ahead["for"];
  }
): Decided => {
  const { at, isForOne, key, whom } = asked;
  const standing = aheadOf(current, key, at);
  if (standing !== undefined && standing.for?.id !== whom?.id) {
    return { answer: takenFor(standing) };
  }
  const isRefused = asked.isRefused || standing?.refused === true;
  const isGiven = isForOne
    ? standing?.given === true
    : (current.inputs ?? []).includes(key);
  if (isGiven && !asked.isLost && !(asked.isLasting && isRefused)) {
    const given: Answer = { status: "given" };
    if (standing !== undefined) {
      given.until = standing.until;
    }
    return { answer: given };
  }
  // Asked for already, with nothing new to say: that ask stands, and ends when it would have.
  const isAsked = standing !== undefined && standing.given !== true;
  if (isAsked && (standing.refused === true) === isRefused) {
    return { answer: { status: "asked", until: standing.until } };
  }
  const ahead = newAsk(key, at, whom, asked.seen, isRefused);
  const next = withAhead(withoutAsked(current, key), ahead);
  return {
    answer: { status: "asked", until: ahead.until },
    next: isForOne || asked.isLost ? withoutGiven(next, key) : next,
  };
};

const ask = Effect.fnUntraced(function* ask(input: Asked) {
  const { declared, record, service } = yield* resolveInput(input);
  if (declared === undefined) {
    return yield* inputRefused(
      say("input-functions.not-declared", { service: nameOf(service) })
    );
  }
  const whom = input.for;
  const isForOne = declared.for_whom === true;
  const bad = whyNotWhom(isForOne, whom);
  if (bad !== undefined) {
    return yield* inputRefused(bad);
  }
  // What is over goes first, its value with it: this ask may take its place on the account.
  yield* dropPastHeld(record);
  const seen = isForOne
    ? yield* lookAtKey(record).pipe(
        Effect.catchTag("TokenStoreFailed", () =>
          unavailable(service.id, say("input-functions.store-silent"))
        )
      )
    : undefined;
  if (seen !== undefined) {
    yield* dropOfAnotherKey(record, seen);
  }
  const key = givenKey(service.id, declared.name);
  const at = yield* now;
  const lost = yield* isLost(service, record, declared.name, whom?.id, at);
  const decided: Decided[] = [];
  const written = yield* modifyAccount(record, (current) => {
    if (!sameAccount(current, record)) {
      return Option.none();
    }
    const one = decide(current, {
      at,
      isForOne,
      isLasting: declared.once !== true,
      isLost: lost,
      isRefused: input.refused === true,
      key,
      seen,
      whom,
    });
    decided.push(one);
    return Option.fromNullishOr(one.next);
  });
  const last = decided.at(-1);
  if (
    last === undefined ||
    (last.next !== undefined && Option.isNone(written))
  ) {
    return yield* unavailable(service.id, say("input-functions.not-asked"));
  }
  const { answer } = last;
  if (Option.isSome(written) && answer.until !== undefined) {
    if (lost) {
      yield* letGo({ input: key, isForOne, record });
    }
    // Given before the service said that it is for one person: no request can carry it.
    if (isForOne && (written.value.before.inputs ?? []).includes(key)) {
      yield* letGo({ input: key, isForOne: false, record });
    }
    yield* tellInput(record, service.id, declared.name, "asked");
    yield* dropLater(record, answer.until);
  }
  (yield* EvlogLogger).set({ connect: { status: answer.status } });
  return { account: record.account, ...answer };
});

export const askInputLive = implement(askInput, (input) =>
  Effect.gen(function* askHandler() {
    const { id } = yield* findService(input.service);
    if (!(yield* callerOwns(id))) {
      return yield* new NotOwner({ service: id });
    }
    // Not while a value is given, sent or deleted: what is looked at stays so until it is written.
    return yield* ask(input).pipe(changingAccount(id));
  })
);
