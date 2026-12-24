// Where a feed is read from. A paid show gives each listener an address of their own, and that
// address is the key: whoever has it hears the show as them. So an address that may hold one is
// kept in iii's `secrets` worker, readable by this worker alone, and never in the database, an
// answer, an event or a log; only its host is shown. A public address is kept with the feed.
import { Effect, Option, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { FeedRefused } from "./errors.ts";
import type { Address } from "./fetch-feed.ts";

/** Under this name, this worker's own secrets; one a person named themselves is only read. */
const OWN = `${manifest.name}.feed.`;

const KEY_NAMES =
  /^(?:.*(?:auth|key|token|secret|sig|signature|pass|password|pwd|jwt|user|member|subscriber|session|access|hash|pin|code).*)$/iu;
const KEY_PATHS = /\/(?:private|members?|premium|subscribers?|rss-auth)\//iu;
/** Services that give each listener an address of their own. */
const KEY_HOSTS =
  /(?:^|\.)(?:patreon\.com|supportingcast\.fm|supercast\.(?:com|tech)|memberful\.com|glow\.fm|libsynpro\.com)$/iu;
/** Long and mixed enough to be a key rather than a word: a UUID, a token, a digest. */
const isOpaque = (text: string) =>
  text.length >= 16 && /\d/u.test(text) && /[a-z]/iu.test(text);

export type Privacy = "public" | "maybe" | "private";

/**
 * Whether an address holds a key: `private` when it plainly does, `maybe` when something in it
 * could be one (many public hosts name shows by a UUID), and `public` otherwise. Anything but
 * `public` is kept as a secret; an agent may not hand over one that is plainly private.
 */
export const privacyOf = (url: URL): Privacy => {
  if (
    url.username !== "" ||
    url.password !== "" ||
    KEY_HOSTS.test(url.hostname) ||
    KEY_PATHS.test(url.pathname) ||
    [...url.searchParams.keys()].some((name) => KEY_NAMES.test(name))
  ) {
    return "private";
  }
  const parts = [
    ...url.pathname.split("/").flatMap((part) => part.split(/[.:~]/u)),
    ...url.searchParams.values(),
  ];
  return parts.some(isOpaque) ? "maybe" : "public";
};

/** Percent-encoding undone, or the text as it is when it is not that. */
const plainly = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** What in a feed's address could be the key: long parts of its path, its query's values. */
export const keysIn = (address: {
  readonly password?: string | undefined;
  readonly url: string;
}) => {
  const url = new URL(address.url);
  return [
    ...url.pathname.split("/").filter((part) => part.length >= 12),
    ...[...url.searchParams.values()].filter((value) => value.length >= 6),
    ...(address.password === undefined || address.password === ""
      ? []
      : [address.password]),
  ].flatMap((part) => [part, plainly(part)]);
};

const SCHEMES = /^(?:feed|itpc|pcast|podcast):(?:\/\/)?/iu;

/**
 * An address as a person gives it, with its sign-in taken out of it: `feed:` and its kin are
 * podcast apps' own spellings of a web address, and one without a scheme is https.
 */
export const readAddress = (
  text: string,
  signIn: {
    readonly username?: string | undefined;
    readonly password?: string | undefined;
  } = {}
): Option.Option<Address> => {
  const bare = text.trim().replace(SCHEMES, "");
  const url = URL.parse(/^https?:\/\//iu.test(bare) ? bare : `https://${bare}`);
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    !(url.hostname.includes(".") || url.hostname === "localhost")
  ) {
    return Option.none();
  }
  const username = signIn.username ?? plainly(url.username);
  const password = signIn.password ?? plainly(url.password);
  url.username = "";
  url.password = "";
  url.hash = "";
  return Option.some(
    username === "" && password === ""
      ? { url: url.href }
      : { password, url: url.href, username }
  );
};

/** An address without what may differ between two spellings of it. */
export const sameness = (address: string) => {
  const url = new URL(address);
  return `${url.host.replace(/^www\./u, "")}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
};

const AddressJson = Schema.fromJsonString(
  Schema.Struct({
    password: Schema.optionalKey(Schema.String),
    url: Schema.String,
    username: Schema.optionalKey(Schema.String),
  })
);

export const compareAndSet = defineFunction({
  description:
    "Replace a vault secret if its value matches expected; null expects absence.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

export const secretDelete = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

// What the secrets worker said may pass on its backend's words, so only the fact is kept.
const unavailable = () => new FeedRefused({ reason: "secrets_unavailable" });

/** What a secret this worker may read holds, or none. */
export const heldSecret = (name: string) =>
  resolveSecret(`secret://${name}`).pipe(
    Effect.map((value) => Option.some(Redacted.value(value))),
    Effect.catchIf(
      ({ code }) => code === "SECRET_NOT_FOUND" || code === "SECRET_FORBIDDEN",
      () => Effect.succeed(Option.none<string>())
    ),
    Effect.mapError(unavailable)
  );

/** The name a feed's private address is kept under. */
export const ownName = (feedId: string) => `${OWN}${feedId}`;

/** The address kept under a secret's name: this worker's own, or a plain address a person keeps. */
export const keptAddress = (name: string) =>
  Effect.gen(function* readKept() {
    const value = yield* heldSecret(name);
    // The secret as this worker wrote it, or the plain address a person keeps under a name.
    const address = value.pipe(
      Option.flatMap((text) =>
        Option.match(Schema.decodeOption(AddressJson)(text), {
          // Only what is plainly an address: a key named by mistake must not be asked for as a host.
          onNone: () =>
            /^\s*[a-z]+:\/\//iu.test(text) ? readAddress(text) : Option.none(),
          onSome: ({ url, ...signIn }) => readAddress(url, signIn),
        })
      )
    );
    return yield* Option.match(address, {
      onNone: () => Effect.fail(new FeedRefused({ reason: "address_missing" })),
      onSome: (found) =>
        Effect.succeed(Redacted.make(found, { label: "feed address" })),
    });
  });

/** Keeps a value under a name that has none; answers what is kept, another copy's if it came first. */
export const keepNew = (name: string, value: string) =>
  Effect.gen(function* keepFirst() {
    yield* call(compareAndSet, {
      consumers: [manifest.name],
      expected: null,
      name,
      value,
    }).pipe(Effect.mapError(unavailable));
    return yield* Option.match(yield* heldSecret(name), {
      onNone: () => Effect.fail(unavailable()),
      onSome: Effect.succeed,
    });
  });

/** Keeps a private address for a feed, replacing the one it had. */
export const keepAddress = (
  feedId: string,
  address: Redacted.Redacted<Address>
) =>
  Effect.gen(function* keep() {
    const name = ownName(feedId);
    const { swapped } = yield* call(compareAndSet, {
      consumers: [manifest.name],
      expected: Option.getOrNull(yield* heldSecret(name)),
      name,
      value: JSON.stringify(Redacted.value(address)),
    }).pipe(Effect.mapError(unavailable));
    // Another write came between: nothing was kept, and trying again reads what is there now.
    return swapped ? name : yield* unavailable();
  });

/** Deletes a feed's address, when this worker keeps it; one a person named stays theirs. */
export const dropAddress = (name: string) =>
  Effect.gen(function* drop() {
    if (!name.startsWith(OWN) || Option.isNone(yield* heldSecret(name))) {
      return;
    }
    yield* call(secretDelete, { name }).pipe(Effect.mapError(unavailable));
  });
