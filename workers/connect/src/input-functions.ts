// Giving, replacing and removing one of an account's inputs: the person's acts on the Connections
// page, which only connect and its page may call. Connect keeps the text or the file's bytes itself,
// under a name it derives and the page never shows.
import { Effect, Option, Redacted, Struct } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  findAccount,
  findService,
  modifyAccount,
  now,
  sameAccount,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { inputChanged, removeInput, setInput } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { inputRefused, unavailable as serviceUnavailable } from "./failures.ts";
import { dropLater, dropOfAnotherKey } from "./input-over.ts";
import {
  aheadOf,
  keptFor,
  secretOf,
  untilFrom,
  withAhead,
  withoutAhead,
} from "./inputs-ahead.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { deleteKept, letGo, noteAgain, noteKept } from "./inputs-kept.ts";
import { isOfAnotherKey, lookAtKey, underKey } from "./inputs-key.ts";
import {
  givenKey,
  tellInput,
  whyNotFile,
  withInput,
  withoutAsked,
  withoutGiven,
} from "./inputs.ts";
import { nameOf, say } from "./said.ts";
import { TokenStore } from "./token-store.ts";
import { changingAccount } from "./web-links.ts";

// The secret store's own message is iii's secrets worker's text, so only the fact is said.
const unavailable = (service: Service) => () =>
  serviceUnavailable(service.id, say("input-functions.store-silent"));

/** The service, the account and the declared input a call names. */
export const resolveInput = Effect.fnUntraced(function* resolveInput(input: {
  readonly service: string;
  readonly account?: string;
  readonly input: string;
}) {
  const service = yield* findService(input.service);
  const record = yield* findAccount(
    suiteOf(service),
    input.account,
    service.id
  );
  const log = yield* EvlogLogger;
  log.set({
    connect: {
      account: record.account,
      input: input.input,
      service: service.id,
    },
  });
  const declared = (service.api.inputs ?? []).find(
    (each) => each.name === input.input
  );
  return { declared, record, service };
});

// Neither runs while the account is removed (changingAccount): a value given then would be left
// with no account.
export const setInputLive = implement(setInput, (input) =>
  Effect.gen(function* setInputHandler() {
    const { declared, record, service } = yield* resolveInput(input);
    if (declared === undefined) {
      return yield* inputRefused(
        say("input-functions.not-declared", { service: nameOf(service) })
      );
    }
    const isFile = declared.kind === "file";
    const value = isFile ? input.file_base64 : input.text;
    if (value === undefined) {
      return yield* inputRefused(
        say(
          isFile ? "input-functions.file-needed" : "input-functions.text-needed"
        )
      );
    }
    const bad = isFile ? whyNotFile(declared, value) : undefined;
    if (bad !== undefined) {
      return yield* inputRefused(bad);
    }
    const key = givenKey(service.id, declared.name);
    const at = yield* now;
    // For one person: only while the page still asks for the very one it showed, and the account has
    // the key it was asked under.
    const isForOne = declared.for_whom === true;
    const seen = isForOne
      ? yield* lookAtKey(record).pipe(Effect.mapError(unavailable(service)))
      : undefined;
    const isAskedFor = (current: AccountRecord) => {
      if (seen === undefined) {
        return true;
      }
      const standing = aheadOf(current, key, at);
      return (
        input.for_id !== undefined &&
        standing?.for?.id === input.for_id &&
        !isOfAnotherKey(standing, seen)
      );
    };
    if (seen !== undefined) {
      yield* dropOfAnotherKey(record, seen);
    }
    if (!isAskedFor(record)) {
      return yield* inputRefused(say("input-functions.for-whom-changed"));
    }
    const secret =
      input.for_id !== undefined && isForOne
        ? keptFor(input.for_id, value)
        : value;
    // Written for connect alone (no other reader), replacing whatever was kept.
    const name = secretOf(service.id, record.account, declared.name, isForOne);
    const store = yield* TokenStore;
    const kept = { input: key, isForOne, record };
    yield* isForOne ? noteKept(kept) : noteAgain(kept);
    // One kept for other workers only cannot be read, so it goes before the new one is written.
    const before = yield* Effect.gen(function* before() {
      if ((yield* store.access(name)) !== "forbidden") {
        return yield* store.read(name);
      }
      yield* store.remove(name);
      return Option.none<Redacted.Redacted>();
    }).pipe(Effect.mapError(unavailable(service)));
    const written = yield* store
      .write(name, Redacted.make(secret), before)
      .pipe(Effect.mapError(unavailable(service)));
    if (!written) {
      return yield* serviceUnavailable(
        service.id,
        say("input-functions.not-kept")
      );
    }
    const until = untilFrom(at);
    const recorded = yield* modifyAccount(record, (current) => {
      if (!(sameAccount(current, record) && isAskedFor(current))) {
        return Option.none();
      }
      const standing = isForOne ? aheadOf(current, key, at) : undefined;
      if (standing === undefined || seen === undefined) {
        return Option.some(withInput(current, key));
      }
      const given: Ahead = {
        ...Struct.omit(standing, ["refused"]),
        given: true,
        until,
      };
      // An ask of a connect from before says nothing of a key: from now on it is this one.
      return Option.some(withAhead(current, underKey(given, seen)));
    });
    if (Option.isNone(recorded)) {
      // Not on the account, so nothing would ever use it.
      yield* letGo(kept);
      return yield* serviceUnavailable(
        service.id,
        say("input-functions.not-kept")
      );
    }
    yield* tellInput(record, service.id, declared.name, "given");
    if (isForOne) {
      yield* dropLater(record, until);
    }
    return {
      account: record.account,
      input: declared.name,
      service: service.id,
    };
  }).pipe(changingAccount(input.service))
);

export const removeInputLive = implement(removeInput, (input) =>
  Effect.gen(function* removeInputHandler() {
    const { declared, record, service } = yield* resolveInput(input);
    const given = givenKey(service.id, input.input);
    const isForOne = declared?.for_whom === true;
    // The person said yes about the one the page showed: nobody else's goes in their place.
    const standing = aheadOf(record, given, yield* now);
    if (
      input.for_id !== undefined &&
      standing !== undefined &&
      standing.for?.id !== input.for_id
    ) {
      return yield* inputRefused(say("input-functions.for-whom-changed"));
    }
    const tellGone = tellInput(record, service.id, input.input, "not_given");
    const deleted = (isAhead: boolean) =>
      deleteKept({ input: given, isForOne: isAhead, record }).pipe(
        Effect.mapError(unavailable(service))
      );
    if (input.asked_only !== true) {
      yield* deleted(isForOne);
      if (isForOne) {
        // It is gone: the account says so, whatever becomes of one given before the service said
        // that it is for one person.
        yield* updateAccount(record, (current) =>
          withoutAhead(current, [given])
        );
        yield* deleted(false).pipe(Effect.tapError(() => tellGone));
      }
    }
    yield* updateAccount(record, (current) => {
      // What was given meanwhile stays when only the asking stops.
      const isGiven =
        (current.inputs_ahead ?? []).find((each) => each.input === given)
          ?.given === true;
      const asked = withoutAsked(current, given);
      const left =
        input.asked_only === true && isGiven
          ? asked
          : withoutAhead(asked, [given]);
      return input.asked_only === true ? left : withoutGiven(left, given);
    });
    yield* tellGone;
    return {
      account: record.account,
      input: input.input,
      service: service.id,
    };
  }).pipe(changingAccount(input.service))
);

/** connect::inputs::on-changed: what it is raised with is what observers see. */
export const inputChangedLive = implement(inputChanged, (event) =>
  Effect.gen(function* inputChangedHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: event });
    return {};
  })
);
