// Giving, replacing and removing one of an account's inputs: the person's acts on the Accounts
// page, which only connect and its page may call. A text is given through the console's secrets
// field, under the name connect derives; a file's bytes come to connect, which keeps them itself.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  findAccount,
  findService,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import {
  InputRefused,
  removeInput,
  ServiceUnavailable,
  setInput,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { givenKey, inputSecret, whyNotFile } from "./inputs.ts";
import { secretRef, sharedBeyondConnect, TokenStore } from "./token-store.ts";

const unavailable =
  (service: Service) => (failure: { readonly message: string }) =>
    new ServiceUnavailable({ reason: failure.message, service: service.id });

/** The service, the account and the declared input a call names. */
const resolveInput = Effect.fnUntraced(function* resolveInput(input: {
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

export const setInputLive = implement(setInput, (input) =>
  Effect.gen(function* setInputHandler() {
    const { declared, record, service } = yield* resolveInput(input);
    if (declared === undefined) {
      return yield* new InputRefused({
        reason: `${service.name} declares no input ${input.input}`,
      });
    }
    const name = inputSecret(service.id, record.account, declared.name);
    const store = yield* TokenStore;
    if (declared.kind === "file") {
      const base64 = input.file_base64;
      const bad =
        base64 === undefined
          ? `${declared.label} is a file: give its bytes`
          : whyNotFile(declared, base64);
      if (bad !== undefined || base64 === undefined) {
        return yield* new InputRefused({ reason: bad ?? "no file given" });
      }
      // Written for connect alone (no other reader), replacing whatever was kept.
      const before = yield* store
        .read(name)
        .pipe(Effect.mapError(unavailable(service)));
      const written = yield* store
        .write(name, Redacted.make(base64), before)
        .pipe(Effect.mapError(unavailable(service)));
      if (!written) {
        return yield* new ServiceUnavailable({
          reason: "the file could not be kept; give it again",
          service: service.id,
        });
      }
    } else {
      // A text comes from the console's secrets field, under the name connect derives, and is
      // taken only while connect is its one reader.
      if (input.secret !== secretRef(name)) {
        return yield* new InputRefused({
          reason: `${declared.label} is given on the Accounts page, which keeps it as ${secretRef(name)}`,
        });
      }
      const present = yield* store
        .readersOf(name)
        .pipe(Effect.mapError(unavailable(service)));
      if (Option.isNone(present) || (yield* sharedBeyondConnect(name))) {
        return yield* new InputRefused({
          reason: `${secretRef(name)} is not a secret given to connect alone`,
        });
      }
    }
    yield* updateAccount(record, (current) => ({
      ...current,
      inputs: [
        ...new Set([
          ...(current.inputs ?? []),
          givenKey(service.id, declared.name),
        ]),
      ],
    }));
    return {
      account: record.account,
      input: declared.name,
      service: service.id,
    };
  })
);

export const removeInputLive = implement(removeInput, (input) =>
  Effect.gen(function* removeInputHandler() {
    const { record, service } = yield* resolveInput(input);
    yield* (yield* TokenStore)
      .remove(inputSecret(service.id, record.account, input.input))
      .pipe(Effect.mapError(unavailable(service)));
    yield* updateAccount(record, (current) => ({
      ...current,
      inputs: (current.inputs ?? []).filter(
        (each) => each !== givenKey(service.id, input.input)
      ),
    }));
    return {
      account: record.account,
      input: input.input,
      service: service.id,
    };
  })
);
