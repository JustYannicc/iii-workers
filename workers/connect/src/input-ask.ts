// connect::inputs::ask: a service's own worker asks the person for an input before a request needs
// it, and says whom it is for (inputs-ahead.ts). One at a time for each input, for an hour: a second
// ask never takes the place of one the person may be answering just now.
import { Effect, Option } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { findService, modifyAccount, now, sameAccount } from "./accounts.ts";
import { askInput, NotOwner } from "./contracts.ts";
import { inputRefused, unavailable } from "./failures.ts";
import { resolveInput } from "./input-functions.ts";
import { dropLater, dropPast } from "./input-over.ts";
import { aheadOf, untilFrom, withAhead } from "./inputs-ahead.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { givenKey, tellInput, withoutAsked } from "./inputs.ts";
import { callerOwns } from "./owner-only.ts";
import { nameOf, say } from "./said.ts";

export const askInputLive = implement(askInput, (input) =>
  Effect.gen(function* ask() {
    const { id } = yield* findService(input.service);
    if (!(yield* callerOwns(id))) {
      return yield* new NotOwner({ service: id });
    }
    const { declared, record, service } = yield* resolveInput(input);
    if (declared === undefined) {
      return yield* inputRefused(
        say("input-functions.not-declared", { service: nameOf(service) })
      );
    }
    const whom = input.for;
    if ((declared.for_whom === true) !== (whom !== undefined)) {
      return yield* inputRefused(
        say(whom === undefined ? "inputs.for-whom-unsaid" : "inputs.for-nobody")
      );
    }
    // What is over goes first, its value with it: this ask may take its place on the account.
    yield* dropPast(record);
    const key = givenKey(service.id, declared.name);
    const at = yield* now;
    const until = untilFrom(at);
    let answer: Types.Mutable<
      Pick<typeof askInput.output.Type, "for_id" | "status" | "until">
    > = { status: "asked", until };
    const written = yield* modifyAccount(record, (current) => {
      if (!sameAccount(current, record)) {
        return Option.none();
      }
      if (whom === undefined && (current.inputs ?? []).includes(key)) {
        answer = { status: "given" };
        return Option.none();
      }
      const standing = aheadOf(current, key, at);
      if (standing !== undefined && standing.for?.id !== whom?.id) {
        answer = { status: "taken", until: standing.until };
        if (standing.for !== undefined) {
          answer.for_id = standing.for.id;
        }
        return Option.none();
      }
      if (standing?.given === true) {
        answer = { status: "given", until: standing.until };
        return Option.none();
      }
      answer = { status: "asked", until };
      const asked: Types.Mutable<Ahead> = { input: key, until };
      if (whom !== undefined) {
        asked.for = whom;
      }
      if (input.refused === true || standing?.refused === true) {
        asked.refused = true;
      }
      return Option.some(withAhead(withoutAsked(current, key), asked));
    });
    if (answer.status === "asked") {
      if (Option.isNone(written)) {
        return yield* unavailable(service.id, say("input-functions.not-asked"));
      }
      yield* tellInput(record, service.id, declared.name, "asked");
      yield* dropLater(record, until);
    }
    (yield* EvlogLogger).set({ connect: { status: answer.status } });
    return { account: record.account, ...answer };
  })
);
