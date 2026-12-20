// Only deployments that authenticate and pin these exact connection names can grant access.
// Never infer a person from a browser prefix, request fields or caller-provided metadata.
import { Config, Context, Effect, Layer } from "effect";
import { CurrentInvocation } from "iii-effect";

import { InboxError } from "./contracts.ts";

interface Grants {
  readonly owners: readonly string[];
  readonly readers: readonly string[];
  readonly answerers: readonly string[];
}

export const Access = Context.Reference<Grants>("inbox/Access", {
  defaultValue: () => ({ owners: [], readers: [], answerers: [] }),
});

const names = (variable: string) =>
  Config.String(variable).pipe(
    Config.withDefault(""),
    Effect.map((value) =>
      value
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0 && !name.includes("*"))
    ),
    Effect.orElseSucceed((): readonly string[] => [])
  );

export const configuredAccess = Layer.effect(Access)(
  Effect.all({
    owners: names("INBOX_OWNERS"),
    readers: names("INBOX_READERS"),
    answerers: names("INBOX_ANSWERERS"),
  })
);

const shared = new Set([
  "harness",
  "mcp-server",
  "mcp-apps",
  "inbox",
  "http",
  "cron",
  "queue",
  "iii-engine",
]);
export const authorize = (role: keyof Grants) =>
  Effect.gen(function* identify() {
    const invocation = yield* CurrentInvocation;
    const name = invocation?.caller?.worker;
    const access = yield* Access;
    if (
      invocation?.observer !== undefined ||
      name === undefined ||
      name.trim() === "" ||
      shared.has(name) ||
      !access[role].includes(name) ||
      (role === "answerers" && !access.readers.includes(name))
    ) {
      return yield* new InboxError({ reason: "forbidden" });
    }
    return name;
  });
