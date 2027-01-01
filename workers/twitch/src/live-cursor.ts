// Twitch orders live streams by viewers. On a page read again the ids already given
// are a better place to resume than a row number, even across changes in that order.
import { Effect, Schema } from "effect";
import { ServiceFailed } from "watching/backend";

const Resume = Schema.fromJsonString(
  Schema.Struct({
    account: Schema.String,
    after: Schema.NullOr(Schema.NonEmptyString),
    seen: Schema.Array(Schema.String),
  })
);

export const liveCursor = (
  account: string,
  after: string | null,
  seen: ReadonlySet<string>
) =>
  Buffer.from(
    Schema.encodeSync(Resume)({ account, after, seen: [...seen] })
  ).toString("base64url");

export const resumeLive = (account: string, cursor: string) =>
  Effect.gen(function* resume() {
    const read = Schema.decodeUnknownOption(Resume)(
      Buffer.from(cursor, "base64url").toString("utf-8")
    );
    if (read._tag === "Some") {
      const { after, seen } = read.value;
      if (
        (after !== null || seen.length > 0) &&
        liveCursor(account, after, new Set(seen)) === cursor
      ) {
        return read.value;
      }
    }
    return yield* new ServiceFailed({
      code: "bad_cursor",
      reason:
        "Use the next_cursor from a page of this account's followed streams or start again without one.",
      service: "twitch",
    });
  });
