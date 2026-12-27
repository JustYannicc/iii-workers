import { Data, Predicate } from "effect";

/** Why a call to 1Password failed, as the functions answer it. Never the SDK's own message. */
export type FailureKind =
  /** No token: not in the environment, and no token file with one. */
  | "token_missing"
  /** The token file can be read by other users, so it is not used. */
  | "token_file_exposed"
  /** OP_CONNECT_HOST is not an address a Connect server may be reached at. */
  | "connect_server_address_invalid"
  /** The Connect server did not answer, or answered with an error. */
  | "connect_server_unreachable"
  /** The Connect server gave no clear answer to a create: an item may have been made. */
  | "create_unconfirmed"
  /** The item was made but did not read back from the Connect server in time; it is being removed. */
  | "not_synced"
  /** The client was replaced while the request was waiting. */
  | "token_changed"
  /** The token was refused, has expired or is malformed. */
  | "auth"
  /** No item (or vault) at the given id. */
  | "not_found"
  /** The token may not do this in that vault. */
  | "permission"
  | "rate_limited"
  /** 1Password refused a write because another one changed the vault at the same moment. */
  | "conflict"
  /** 1Password answered, in words this worker does not know: most often a refusal. */
  | "not_understood"
  /** No answer came, 1Password itself is in trouble, or this worker is. */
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
  [
    "not_found",
    ["not found", "doesn't exist", "does not exist", "couldn't be found"],
  ],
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

// What the SDK says when nothing answered, or 1Password is in trouble itself: what passes without
// anybody doing something. Most of it begins with "authentication error", whatever happened.
const OUTAGE = new RegExp(
  [
    "error sending request",
    "fetch failed",
    "timed? ?out",
    "internal server error",
    String.raw`status code in response: 5\d\d`,
    "a conflict occurred on the server",
    "unexpected error when retrieving response contents",
    "request or response body error",
    "error decoding response body",
  ].join("|"),
  "u"
);

// What it says of a trouble of its own. It passes JavaScript's errors on as text, name first.
const OWN_TROUBLE = new RegExp(
  [
    String.raw`^(?:range|reference|runtime|syntax|type)error\b`,
    "an internal error occurred",
    "invalid client id",
    "message size exceeds the limit",
    "specific to your current device",
  ].join("|"),
  "u"
);

/**
 * What a thrown SDK error means. The SDK (0.5) throws plain `Error`s for most failures, so the
 * message is read, lowercased, against the phrases its core uses ("resource not found", "you are
 * not authenticated", "invalid service account token", "you don't have the right permissions").
 * What fits none of them and is no outage is `not_understood`, so that a refusal in new words is
 * not taken for one. The message itself goes nowhere.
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
  const known = BY_PHRASE.find(([, phrases]) =>
    phrases.some((phrase) => message.includes(phrase))
  )?.[0];
  if (known !== undefined) {
    return new StoreFailed({ kind: known });
  }
  const unanswered =
    message.trim() === "" ||
    OUTAGE.test(message) ||
    OWN_TROUBLE.test(`${error.constructor.name}: ${message}`.toLowerCase()) ||
    OWN_TROUBLE.test(message);
  return new StoreFailed({ kind: unanswered ? "other" : "not_understood" });
};
