// Where a feed is read from. A paid show gives each listener an address of their own, and that
// address is the key: whoever has it hears the show as them. So an address that may hold one is
// kept in iii's `secrets` worker, readable by this worker alone, and never in the database, an
// answer, an event or a log; only its host is shown. A public address is kept with the feed.
import { Effect, Option, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";
import { getDomain } from "tldts";

import manifest from "../package.json" with { type: "json" };
import { FeedRefused } from "./errors.ts";
import type { Address } from "./fetch-feed.ts";

/** Under this name, this worker's own secrets; one a person named themselves is only read. */
const OWN = `${manifest.name}.feed.`;

/** Words that name a key in a query, as whole parts of a name: `auth_token`, never `author`. */
const KEY_NAMES = new Set(
  "access accesstoken apikey auth authkey authtoken code hash jwt key member memberid pass passwd password pin pwd secret session sid sig signature subscriber subscriberid token uid user userid".split(
    " "
  )
);
/** Whether a field of a query says that it holds a key. */
export const namesKey = (name: string) =>
  name
    .replaceAll(/(?<=[a-z])(?=[A-Z])/gu, "_")
    .split(/[^a-z]+/iu)
    .some((part) => KEY_NAMES.has(part.toLowerCase()));
const KEY_PATHS = /\/(?:private|members?|premium|subscribers?|rss-auth)\//iu;
/** Services that give each listener an address of their own. */
const KEY_HOSTS =
  /(?:^|\.)(?:patreon\.com|supportingcast\.fm|supercast\.(?:com|tech)|memberful\.com|glow\.fm)$/iu;

/**
 * Whether an address plainly holds a key. An agent may not hand one over: it was in a chat then.
 * One that does not may hold a key all the same, since a key can look like a word: every address
 * is kept as private until somebody says that anyone can have it.
 */
export const holdsKey = (url: URL) =>
  url.username !== "" ||
  url.password !== "" ||
  KEY_HOSTS.test(url.hostname) ||
  KEY_PATHS.test(url.pathname) ||
  [...url.searchParams.keys()].some(namesKey);

/** Fields by which a link stops working after a while, as storage and delivery networks sign them. */
const EXPIRES = new Set(["exp", "expires", "policy", "se"]);
const ends = (name: string) =>
  EXPIRES.has(name.toLowerCase().replace(/^x-(?:amz|goog)-/u, ""));

/**
 * Whether an address a host redirects to plainly holds a key. A link signed for a while is made for
 * whoever asks, so nothing in its query is the listener's.
 */
export const leadsToKey = (address: string) => {
  const url = new URL(address);
  if ([...url.searchParams.keys()].some(ends)) {
    url.search = "";
  }
  return holdsKey(url);
};

/** Long, or long and mixed, enough to be a key rather than a site's name. */
const isOpaque = (label: string) =>
  label.length >= 16 ||
  (label.length >= 12 && /\d/u.test(label) && /[a-z]/iu.test(label));

/**
 * A host's name in what may be shown and what could be a key. The name its site registered is
 * public however long it is, and without it the rest would name another site.
 */
export const splitHost = (hostname: string) => {
  const labels = hostname.split(".").filter((label) => label !== "");
  // Told by the Public Suffix List; a host without one, such as a number, has nothing to hide.
  const registered =
    getDomain(hostname, { validateHostname: false })?.split(".").length ??
    labels.length;
  const isHidden = (label: string, at: number) =>
    at < labels.length - registered && isOpaque(label);
  return {
    hidden: labels.filter(isHidden),
    shown: labels.filter((label, at) => !isHidden(label, at)),
  };
};

/** The site an address is on, as it may be shown: a key can be part of a host's name too. */
export const siteOf = (address: string) =>
  splitHost(new URL(address).hostname).shown.join(".");

/**
 * Whether a sign-in given for one address may go to another: the same host, or that host once it
 * asks to be read over HTTPS.
 */
export const sameDoor = (from: URL, to: URL) =>
  from.origin === to.origin ||
  (from.protocol === "http:" &&
    to.protocol === "https:" &&
    from.host === to.host);

/** Percent-encoding undone, or the text as it is when it is not that. */
export const plainly = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** The longest address a feed is read from: real ones, signed for a day, stay well below it. */
export const LONGEST_ADDRESS = 4096;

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
    !(url.hostname.includes(".") || url.hostname === "localhost") ||
    url.href.length > LONGEST_ADDRESS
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

/** Most former addresses kept of one feed. */
const MOST_FORMER = 5;

const sameAs = (a: Address) => (b: Address) =>
  a.url === b.url && a.username === b.username && a.password === b.password;

/** A private feed's new address, with those it had: their keys may still stand in its notes. */
export const after = (
  { former = [], ...was }: Address,
  will: Address
): Address => {
  const others = [was, ...former].filter(
    (each, at, all) => !sameAs(will)(each) && all.findIndex(sameAs(each)) === at
  );
  return others.length === 0
    ? will
    : { ...will, former: others.slice(0, MOST_FORMER) };
};

const Asked = Schema.Struct({
  password: Schema.optionalKey(Schema.String),
  url: Schema.String,
  username: Schema.optionalKey(Schema.String),
});
const AddressJson = Schema.fromJsonString(
  Schema.Struct({
    ...Asked.fields,
    former: Schema.optionalKey(Schema.Array(Asked)),
  })
);

const compareAndSet = defineFunction({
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

const secretDelete = defineFunction({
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
          onSome: ({ former, url, ...signIn }) =>
            Option.map(readAddress(url, signIn), (found) =>
              former === undefined ? found : { ...found, former }
            ),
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
