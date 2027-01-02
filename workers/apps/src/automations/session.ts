// The chat an agent's call comes from: the harness stamps it on every call it makes for one, and an
// agent cannot set it.
import { Effect, Option, Schema } from "effect";
import { call, callerName, CurrentInvocation } from "iii-effect";

import { getSession, harnessLinks } from "./harness.ts";
import type { Beginning } from "./harness.ts";
import type { Automation } from "./page-contracts.ts";
import { runOfChat } from "./runs.ts";
import { Store } from "./store.ts";

const readStamp = Schema.decodeUnknownOption(
  Schema.Struct({ __harness_session: Schema.NonEmptyString })
);

export const callersChat = Effect.gen(function* chatOfCaller() {
  if ((yield* callerName) !== "harness") {
    return;
  }
  const invocation = yield* CurrentInvocation;
  // Whoever places an observer on a function of the harness chooses what it calls, and the engine
  // names the harness for it.
  return invocation?.observer === undefined
    ? Option.getOrUndefined(readStamp(invocation?.metadata))?.__harness_session
    : undefined;
});

/** The chat a helper or a side chat belongs to, and any other chat itself, as the harness has it. */
const chatAbove = (chat: string) =>
  call(harnessLinks, { session_id: chat }, { timeout: "5 seconds" }).pipe(
    Effect.map(({ session_id }) => session_id)
  );

/** When a chat was made and who runs it; none when it is gone or cannot be read. */
const madeOf = (chat: string) =>
  call(getSession, { session_id: chat }, { timeout: "5 seconds" }).pipe(
    Effect.option,
    Effect.map((found) => {
      const meta = Option.getOrNull(found)?.meta;
      return meta?.created_at === undefined
        ? undefined
        : { at: meta.created_at, harness: meta.harness ?? "iii" };
    })
  );

/** The chat that saves, as an automation keeps it. Nothing where nobody can say which it is. */
export const savedByCaller = Effect.gen(function* noteSaver() {
  const chat = yield* callersChat;
  if (chat === undefined) {
    return {};
  }
  const made = yield* madeOf(chat);
  return made === undefined
    ? { savedIn: chat }
    : { savedIn: chat, savedInMade: made };
});

/** The chat an automation was last saved in, as the automation has it. */
type SavedBy = Pick<Automation, "savedIn" | "savedInMade">;

/** Whether that chat is still the one it was: not deleted and made anew, not handed on to another agent. */
const isStillIt = ({ savedIn, savedInMade: was }: SavedBy) =>
  savedIn === undefined || was === undefined
    ? Effect.succeed(false)
    : madeOf(savedIn).pipe(
        Effect.map((now) => now?.at === was.at && now.harness === was.harness)
      );

/** Whether an agent of this very chat calls, or a helper or side chat of it. Every doubt is a no. */
export const isFromChat = (automation: SavedBy) =>
  Effect.gen(function* compareChats() {
    const { savedIn: saved } = automation;
    const calling = yield* callersChat;
    const run = calling === undefined ? undefined : runOfChat(calling);
    // An automation that starts another one does it for the chat it was made in.
    const chat =
      run === undefined
        ? calling
        : Option.getOrUndefined(yield* (yield* Store).run(run))?.savedIn;
    if (chat === undefined || saved === undefined) {
      return false;
    }
    const isOfIt =
      chat === saved ||
      (yield* Effect.all([chatAbove(chat), chatAbove(saved)], {
        concurrency: "unbounded",
      }).pipe(
        Effect.map(([own, its]) => own === its),
        Effect.orElseSucceed(() => false)
      ));
    return isOfIt && (yield* isStillIt(automation));
  });

/** An event that comes straight out of a chat's turn carries the chat along: then nobody says who began the run. */
export const beginningOfEvent = CurrentInvocation.pipe(
  Effect.map((invocation): Beginning =>
    invocation?.carried?.["iii.session.id"] === undefined
      ? { begunBy: "event" }
      : {}
  )
);
