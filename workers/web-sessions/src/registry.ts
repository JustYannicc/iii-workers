/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What decides where a session may go and who may use it: each site's description with its
// owner, and which account each vault login signs in. Kept in iii's `secrets` worker with
// web-sessions as the only consumer, written only by compare-and-set, never in `state`, which
// any worker can write: a description rewritten there could send a session or type a password
// somewhere else. This is as strong as `secrets` itself (see the README's Trust section).
import { createHash } from "node:crypto";

import { Clock, Effect, Option, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { Site, SiteUnavailable } from "./contracts.ts";

/** Names under which this worker keeps what is not a session. */
const SITES = `${manifest.name}-sites`;
const LOGINS = `${manifest.name}-logins`;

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

const secretDelete = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

const listSecrets = defineFunction({
  description: "List secret metadata, never values.",
  id: "secrets::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    secrets: Schema.Array(
      Schema.Struct({
        consumers: Schema.Array(Schema.String),
        name: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

const unavailable = (site: string) => (failure: { readonly message: string }) =>
  new SiteUnavailable({
    kind: "temporary",
    reason: `iii's secrets worker: ${failure.message}`,
    site,
  });

/** A secret's value and its raw text (what a compare-and-set expects), or none. */
const read = <A>(name: string, schema: Schema.Codec<A, string>, site: string) =>
  resolveSecret(`secret://${name}`).pipe(
    Effect.map((value) => Option.some(Redacted.value(value))),
    Effect.catchIf(
      (e) => e.code === "SECRET_NOT_FOUND",
      () => Effect.succeed(Option.none<string>())
    ),
    Effect.mapError(unavailable(site)),
    Effect.map(
      Option.flatMap((raw) =>
        Option.getSuccess(Schema.decodeUnknownResult(schema)(raw)).pipe(
          Option.map((value) => ({ raw, value }))
        )
      )
    )
  );

/** Replaces `name` if it still holds `expected` (null: if absent); whether it did. */
const swap = <A>(
  name: string,
  schema: Schema.Codec<A, string>,
  expected: string | null,
  value: A,
  site: string
) =>
  Schema.encodeEffect(schema)(value).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      call(compareAndSet, {
        consumers: [manifest.name],
        expected,
        name,
        value: text,
      })
    ),
    Effect.map((out) => out.swapped),
    Effect.mapError(unavailable(site))
  );

// ── Sites ────────────────────────────────────────────────────────────────────────────────────

export const Entry = Schema.Struct({
  /** The accounts signed in on the site, so a move to other hosts is refused while any are. */
  accounts: Schema.optionalKey(Schema.Array(Schema.String)),
  owner: Schema.String,
  site: Site,
});
export type Entry = typeof Entry.Type;
const EntryJson = Schema.fromJsonString(Entry);

/** A site's description and owner as kept, with the raw value a replacement expects. */
export const siteEntry = (id: string) => read(`${SITES}.${id}`, EntryJson, id);

/** The registered sites, from their secret names, with no secret values read or returned. */
export const siteEntries = (site: string) =>
  call(listSecrets, {}).pipe(
    Effect.map(({ secrets }) => {
      const prefix = `${SITES}.`;
      return [
        ...new Set(
          secrets.flatMap(({ name }) =>
            name.startsWith(prefix) && name.length > prefix.length
              ? [name.slice(prefix.length)]
              : []
          )
        ),
      ];
    }),
    Effect.mapError(unavailable(site)),
    Effect.flatMap((ids) => Effect.all(ids.map(siteEntry))),
    Effect.map((entries) =>
      entries.flatMap((entry) =>
        Option.isSome(entry) ? [entry.value.value] : []
      )
    )
  );

/** Writes a site's entry if it still holds `expected` (null: only if there is none). */
export const putSite = (expected: string | null, entry: Entry) =>
  swap(
    `${SITES}.${entry.site.id}`,
    EntryJson,
    expected,
    entry,
    entry.site.id
  ).pipe(
    // A site written here is seen by the next answer, not after the list's few seconds.
    Effect.ensuring(
      Effect.sync(() => {
        recentSites.clear();
      })
    )
  );

/** How long the list of registered sites is kept for answers that need every site. */
const SITES_FRESH_MS = 5000;

/** The registered sites as last listed, and when: one list serves many hosts' answers. */
const recentSites = new Map<
  "all",
  { readonly at: number; readonly entries: readonly Entry[] }
>();

/**
 * The registered sites, listed at most every few seconds: a browser asks for each new host a page
 * loads, and listing reads every site's entry. A site written by this worker clears it at once.
 */
export const recentSiteEntries = (site: string) =>
  Effect.gen(function* recent() {
    const now = yield* Clock.currentTimeMillis;
    const kept = recentSites.get("all");
    if (kept !== undefined && now - kept.at < SITES_FRESH_MS) {
      return kept.entries;
    }
    const entries = yield* siteEntries(site);
    recentSites.set("all", { at: now, entries });
    return entries;
  });

/** Adds or drops an account in its site's entry, retrying while another write overlaps. */
export const noteAccount = (site: string, account: string, present: boolean) =>
  Effect.gen(function* note() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const kept = yield* siteEntry(site);
      if (Option.isNone(kept)) {
        return yield* Effect.void;
      }
      const before = kept.value.value.accounts ?? [];
      const accounts = present
        ? [...new Set([...before, account])]
        : before.filter((a) => a !== account);
      if (
        accounts.length === before.length &&
        before.includes(account) === present
      ) {
        return yield* Effect.void;
      }
      const swapped = yield* putSite(kept.value.raw, {
        ...kept.value.value,
        accounts,
      });
      if (swapped) {
        return yield* Effect.void;
      }
    }
    return yield* Effect.fail(
      new SiteUnavailable({
        kind: "temporary",
        reason: "the site's entry kept changing; try again",
        site,
      })
    );
  });

// ── Vault logins ─────────────────────────────────────────────────────────────────────────────

const Holder = Schema.Struct({
  account: Schema.String,
  /** The hosts the site named when the login was given: it is never typed anywhere else. */
  hosts: Schema.Array(Schema.String),
  site: Schema.String,
});
export type Holder = typeof Holder.Type;
const HolderJson = Schema.fromJsonString(Holder);

/** A login reference's key: a digest, so the reference itself is never part of a name. */
const loginKey = (name: string) =>
  `${LOGINS}.${createHash("sha256").update(name).digest("hex").slice(0, 40)}`;

/** Which account a vault secret signs in, if any. */
export const loginHolder = (name: string, site: string) =>
  read(loginKey(name), HolderJson, site);

/** Binds a vault secret to an account if nothing holds it yet; whether it did. */
export const bindLogin = (name: string, holder: Holder) =>
  swap(loginKey(name), HolderJson, null, holder, holder.site);

/** Frees a vault secret an account held. */
export const unbindLogin = (name: string) =>
  call(secretDelete, { name: loginKey(name) }).pipe(Effect.ignore);
