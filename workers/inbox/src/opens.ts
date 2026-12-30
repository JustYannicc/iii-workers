// What a tap on one of Inbox's messages opens. A held call has its decision page, where this installation has
// one that decides. Anything else, and a held call too where that is chosen, opens the chat it waits in, in the
// console. The machine's choice, from the environment: a link in a message is no caller's to set.
import { Config, Context, Effect, Layer, Schema } from "effect";

export interface Opens {
  /** The console's origin; undefined: a message that does not lead to the decision page has no link. */
  readonly console?: string | undefined;
  /** What a held call's message opens. */
  readonly heldCalls: "chat" | "page";
}

export const OpensWith = Context.Reference<Opens>("inbox/OpensWith", {
  defaultValue: () => ({ heldCalls: "page" }),
});

const originOf = (given: string) => {
  const url = URL.parse(given);
  return url?.protocol === "https:" && url.origin === given.replace(/\/$/u, "")
    ? url.origin
    : undefined;
};

/** A start with a value it can't use goes on without it: a message without a link beats none. */
export const configuredOpens = Layer.effect(OpensWith)(
  Effect.gen(function* readOpens() {
    const given = (yield* Config.String("INBOX_CONSOLE_URL").pipe(
      Config.withDefault("")
    )).trim();
    const wanted = (yield* Config.String("INBOX_HELD_CALLS_OPEN").pipe(
      Config.withDefault("page")
    )).trim();
    const origin = originOf(given);
    if (given !== "" && origin === undefined) {
      yield* Effect.logWarning(
        "INBOX_CONSOLE_URL must be an https origin, no path. Inbox goes on as if it were unset."
      );
    }
    const isKnown = Schema.is(Schema.Literals(["chat", "page"]));
    if (!isKnown(wanted) || (wanted === "chat" && origin === undefined)) {
      yield* Effect.logWarning(
        "INBOX_HELD_CALLS_OPEN must be page, or chat together with INBOX_CONSOLE_URL. Inbox goes on as if it were page."
      );
    }
    return {
      console: origin,
      heldCalls: wanted === "chat" && origin !== undefined ? "chat" : "page",
    } as const;
  }).pipe(Effect.orElseSucceed(() => ({ heldCalls: "page" }) as const))
);
