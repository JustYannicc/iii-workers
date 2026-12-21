import { Data, Predicate } from "effect";

/** Why a call to 1Password failed, as the functions answer it. Never the SDK's own message. */
export type FailureKind =
  /** No service account token: not in the environment, and no token file with one. */
  | "token_missing"
  /** The token file can be read by other users, so it is not used. */
  | "token_file_exposed"
  /** The client was replaced while the request was waiting. */
  | "token_changed"
  /** The token was refused, has expired or is malformed. */
  | "auth"
  /** No item (or vault) at the given id. */
  | "not_found"
  /** The service account may not do this in that vault. */
  | "permission"
  | "rate_limited"
  /** 1Password refused a write because another one changed the vault at the same moment. */
  | "conflict"
  | "other";

export class StoreFailed extends Data.TaggedError("StoreFailed")<{
  readonly kind: FailureKind;
}> {}

// The SDK's own error classes, by name rather than `instanceof`, so a stand-in or a second copy
// of the SDK is read the same way.
const BY_CLASS = new Map<string, FailureKind>([
  ["AuthExpiredError", "auth"],
  ["DesktopSessionExpiredError", "auth"],
  ["RateLimitExceededError", "rate_limited"],
]);

// What the SDK's messages say, checked in this order.
const BY_PHRASE: readonly (readonly [FailureKind, readonly string[]])[] = [
  [
    "auth",
    [
      "service account token",
      "not authenticated",
      "unauthorized",
      "auth expired",
    ],
  ],
  ["not_found", ["not found", "doesn't exist", "does not exist"]],
  ["permission", ["permission", "forbidden"]],
  [
    "rate_limited",
    [
      "rate limit exceeded",
      "rate limit reached",
      "rate limited",
      "too many requests",
      "maximum number of this type of requests",
    ],
  ],
  ["conflict", ["data conflict"]],
];

/**
 * What a thrown SDK error means. The SDK (0.5) throws plain `Error`s for most failures, so the
 * message is read, lowercased, against the phrases its core uses ("resource not found", "you are
 * not authenticated", "invalid service account token", "you don't have the right permissions").
 * The message itself goes nowhere.
 */
export const classify = (error: Error): StoreFailed => {
  if (error instanceof StoreFailed) {
    return error;
  }
  const byClass = BY_CLASS.get(error.constructor.name);
  if (byClass !== undefined) {
    return new StoreFailed({ kind: byClass });
  }
  const message = Predicate.isString(error.message)
    ? error.message.toLowerCase()
    : "";
  if (message.trim() === "rate limit") {
    return new StoreFailed({ kind: "rate_limited" });
  }
  const kind =
    BY_PHRASE.find(([, phrases]) =>
      phrases.some((phrase) => message.includes(phrase))
    )?.[0] ?? "other";
  return new StoreFailed({ kind });
};
