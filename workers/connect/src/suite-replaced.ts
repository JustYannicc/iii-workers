// A worker that changes how its services sign in registers the new shape over its old one. A
// suite has one sign-in, so the new description would be refused beside the old ones still
// stored, and the old ones beside the new after a rollback. Instead, the members of the suite
// that sign in differently, every one of them stored as owned by the worker registering, are
// replaced: the registration is judged as if they were gone; once nothing refuses it, the suite's
// accounts are marked to sign in again when what decides their credential changes (of a member
// replaced, or of the service's own description stored before), then its description is written
// and the old members forgotten. A member another worker owns, one nobody owns or one
// only pinned is not touched, nor one used through a site's own pages when the new service is not
// (or the other way round): the registration is refused as before. Registrations run one at a
// time (registering.ts), and a member is forgotten only while it is the description that was read.
import { createHash } from "node:crypto";

import { Effect, Equal, Option, Schema } from "effect";
import { CurrentInvocation, EvlogLogger } from "iii-effect";

import { accountsOf, membersOf, services, suiteOf } from "./accounts.ts";
import { withoutEnds } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { takeBackService } from "./deliver.ts";
import { collection } from "./records.ts";
import { say, suiteNameOf } from "./said.ts";
import { ownerOf, recordedOwnerOf } from "./service-owners.ts";
import { isWebSession } from "./web-accounts.ts";

/**
 * Everything about signing in but the scopes, which each service of a suite has its own of, and
 * where the end of a key is said, which one worker of a suite may learn before another: the
 * sign-in, and whether and how an account gives its site.
 */
export const signInOf = (service: Service) =>
  [
    service.auth.type === "oauth2"
      ? { ...service.auth, more_scopes: [], scopes: [] }
      : withoutEnds(service.auth),
    service.site ?? null,
    service.identity?.from === undefined ? null : service.identity,
  ] as const;

/**
 * Whether two services sign in alike (signInOf), compared by value: a description read back from
 * the store may hold its keys in another order than the one registered, and is the same.
 */
export const signsInAlike = (a: Service, b: Service) =>
  Equal.equals(signInOf(a), signInOf(b));

/**
 * For each kind of sign-in, the fields of its description that decide the credential
 * (`credential`: who issues it, to which client, where it may go and how it is sent) and the rest
 * (`other`: how the sign-in page asks, which scopes, how an answer is read, what a device calls
 * itself). Every field of every kind is in exactly one list, and a test holds that, so a field
 * added to a description is sorted when it is added.
 */
export const SIGN_IN_FIELDS = {
  amazon_device: {
    // The app's name and version go with the refresh token at every renewal: the client.
    credential: [
      "app_name",
      "app_version",
      "device_type",
      "domain",
      "header",
      "sites",
      "type",
    ],
    other: [
      "device_model",
      "device_name",
      "os_version",
      "software_version",
      "user_agent",
    ],
  },
  api_key: {
    credential: ["fields", "in", "name", "prefix", "read_by", "type"],
    other: ["checked_by", "ends", "renews"],
  },
  aws_identity_center: { credential: ["type"], other: ["scopes"] },
  client_credentials: {
    credential: ["auth_method", "read_by", "token_endpoint", "type"],
    other: ["scope_separator", "scopes"],
  },
  mcp: { credential: ["server", "sign_in_origins", "type"], other: [] },
  mcp_client: {
    credential: [
      "client_metadata_url",
      "scopes",
      "sign_in_origins",
      "type",
      "url",
    ],
    other: [],
  },
  oauth2: {
    credential: [
      "authorization_endpoint",
      "client",
      "issuer",
      "registration_endpoint",
      "token_endpoint",
      // Which token of the answer is the account's (the person's, not the app's).
      "token_path",
      "type",
    ],
    other: [
      "authorization_params",
      "checks_pkce",
      "renewal_refused",
      "rotating_refresh_tokens",
      "more_scopes",
      "scope_param",
      "scope_separator",
      "scopes",
    ],
  },
  pin: {
    credential: [
      "client_header",
      "in",
      "name",
      "origin",
      "product_header",
      "type",
    ],
    other: [
      "code",
      "expires_in",
      "id",
      "link",
      "poll",
      "product",
      "start",
      "token",
    ],
  },
  web_session: { credential: ["site", "type"], other: [] },
} as const satisfies Record<
  Service["auth"]["type"],
  { readonly credential: readonly string[]; readonly other: readonly string[] }
>;

/**
 * The fields of a description's `site` (how an account gives its own address), sorted as
 * SIGN_IN_FIELDS sorts a sign-in's: only its kind decides where a credential goes; the rest is the
 * question a person is asked.
 */
export const SITE_FIELDS = {
  credential: ["kind"],
  other: ["example", "name", "region", "options"],
} as const;

/**
 * Per suite, a digest of what decides its accounts' credential as last registered into it: what
 * its accounts were made with, kept apart from the description, so a service removed and
 * registered again, or moved to another suite and back, is still judged against it. Removing a
 * service never deletes it. Only the digest is kept: a description's credential side may hold what
 * stays in connect.services alone (an Amazon device's type).
 */
const madeWith = collection(
  "connect.suite-sign-ins",
  Schema.Struct({ digest: Schema.String })
);

/**
 * Two names in the order of their code units, whatever the process's locale: the digest kept of a
 * credential side must not change when connect starts under another LANG.
 */
const byCodeUnit = (a: string, b: string) => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

/**
 * What of a service's sign-in decides its accounts' credential: the credential fields of its
 * kind (SIGN_IN_FIELDS) and whether and how an account gives its site. Two descriptions with the
 * same answer issue and send the same credential; anything else (checks_pkce, scopes) may change
 * under accounts that stay connected.
 */
export const credentialSignInOf = (service: {
  readonly auth: { readonly type: Service["auth"]["type"] };
  readonly site?: Service["site"];
}) => {
  const { credential } = SIGN_IN_FIELDS[service.auth.type];
  const kept: readonly string[] = credential;
  return [
    // In one order, so the digest kept of it is the same however the description was written.
    Object.fromEntries(
      Object.entries(service.auth)
        .filter(([field, value]) => kept.includes(field) && value !== undefined)
        .toSorted(([a], [b]) => byCodeUnit(a, b))
    ),
    // Whether and how an account gives its site; the question a person is asked is wording.
    service.site?.kind ?? null,
  ] as const;
};

/**
 * A description's sign-in with what is only wording or order taken out of fields the credential
 * side keeps whole otherwise: a key's fields by name (a label and a default are what a person is
 * asked), and lists of stores and origins in any order.
 */
const credentialFacts = (service: Service): Service => {
  const { auth } = service;
  if (auth.type === "api_key" && auth.fields !== undefined) {
    return {
      ...service,
      auth: {
        ...auth,
        fields: auth.fields
          .map(({ name }) => ({ label: "", name }))
          .toSorted((a, b) => byCodeUnit(a.name, b.name)),
      },
    };
  }
  if (auth.type === "amazon_device") {
    return { ...service, auth: { ...auth, sites: auth.sites.toSorted() } };
  }
  if (
    (auth.type === "mcp" || auth.type === "mcp_client") &&
    auth.sign_in_origins !== undefined
  ) {
    return {
      ...service,
      auth: { ...auth, sign_in_origins: auth.sign_in_origins.toSorted() },
    };
  }
  return service;
};

/** The digest of a description's credential side (credentialSignInOf, credentialFacts). */
export const credentialDigestOf = (service: Service) =>
  createHash("sha256")
    .update(JSON.stringify(credentialSignInOf(credentialFacts(service))))
    .digest("hex");

/** The digest of what a suite's accounts were last made with, if connect has kept one. */
export const madeWithOf = (suite: string) =>
  madeWith.get(suite).pipe(Effect.map(Option.map(({ digest }) => digest)));

/** Keep a registered description's credential side as what its suite's accounts are made with. */
export const rememberMadeWith = (service: Service) =>
  madeWith.set(suiteOf(service), { digest: credentialDigestOf(service) });

/** Whether two descriptions issue and send the same credential (credentialSignInOf), by value. */
export const sameCredential = (a: Service, b: Service) =>
  Equal.equals(
    credentialSignInOf(credentialFacts(a)),
    credentialSignInOf(credentialFacts(b))
  );

/** Whether a stored member of a suite cannot stay beside a service registering into it. */
const conflicts = (member: Service, service: Service) =>
  !signsInAlike(member, service) ||
  // A service naming no suite is the suite of its own id: it takes no other members there.
  service.suite === undefined;

/** Whether the calling worker is stored as this id's owner, and no pin names another. */
const ownedBy = Effect.fnUntraced(function* ownedBy(
  id: string,
  caller: string
) {
  const recorded = yield* recordedOwnerOf(id);
  const owner = yield* ownerOf(id);
  return Option.contains(recorded, caller) && Option.contains(owner, caller);
});

/**
 * The members of the suite a service registers into that this registration replaces: those that
 * sign in differently from it, when the worker registering is stored as the owner of every one.
 * None when there is nothing to replace, or one of them is another worker's, nobody's or only
 * pinned (the registration is then judged, and refused, as before). Decides only: nothing is
 * written.
 */
export const replaceableMembers = Effect.fn("connect.replaceableMembers")(
  function* replaceableMembers(service: Service) {
    const stale = (yield* membersOf(suiteOf(service))).filter(
      (member) => member.id !== service.id && conflicts(member, service)
    );
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (stale.length === 0 || caller === undefined || caller === "") {
      return [];
    }
    // A suite used through a site's own pages, and one that is not, never replace each other:
    // web-sessions keeps the one kind's accounts, connect the other's.
    if (
      stale.some((member) => isWebSession(member) !== isWebSession(service))
    ) {
      return [];
    }
    // Only for a service the caller may register: one it owns, or one nobody owns yet (claim
    // decides that before anything is written).
    const own = yield* ownerOf(service.id);
    if (Option.isSome(own) && own.value !== caller) {
      return [];
    }
    for (const member of stale) {
      if (!(yield* ownedBy(member.id, caller))) {
        return [];
      }
    }
    return stale;
  }
);

/**
 * Before the service's own description is written, once nothing refuses it: when it changes what
 * decides the credential, of a member it replaces or of its own description stored before (the
 * same id registered again), mark the suite's accounts to sign in again. Marked first, so no
 * request uses an account's old credential under the new description, and a write that fails
 * after leaves the accounts asking for a sign-in, never connected under a sign-in they were not
 * made with.
 */
export const markReplaced = Effect.fn("connect.markReplaced")(
  function* markReplaced(
    service: Service,
    stale: readonly Service[],
    before: Option.Option<Service>,
    /** The digest of what the suite's accounts were last made with (madeWithOf). */
    made: Option.Option<string>
  ) {
    // Its own description stored before counts only within this suite: a service moving into
    // another suite changes nothing of that suite's sign-in, whose accounts it never had.
    const own = before.pipe(
      Option.filter((stored) => suiteOf(stored) === suiteOf(service))
    );
    const changed =
      [...stale, ...Option.toArray(own)].some(
        (member) => !sameCredential(member, service)
      ) ||
      Option.exists(made, (digest) => digest !== credentialDigestOf(service));
    if (!changed) {
      return;
    }
    // The accounts were signed in the old way: the new sign-in is asked for, never the old
    // credential used under a sign-in of another kind.
    const credentials = yield* Credentials;
    for (const record of yield* accountsOf(suiteOf(service))) {
      yield* credentials.broken(
        service,
        record,
        say("suite-replaced.signs-in-differently", {
          suite: suiteNameOf(service),
        })
      );
    }
    (yield* EvlogLogger).set({ connect: { marked: true } });
  }
);

/**
 * After the service's own description is written: forget each replaced member while it is still
 * the description that was read; a member left behind is replaced by the next registration.
 * Answers the ids it forgot.
 */
export const replaceMembers = Effect.fn("connect.replaceMembers")(
  function* replaceMembers(stale: readonly Service[]) {
    const forgotten: string[] = [];
    for (const member of stale) {
      if (yield* services.takeIf(member)) {
        forgotten.push(member.id);
        yield* takeBackService(member.id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `could not take back ${member.id}'s deliveries yet`,
              cause
            )
          )
        );
      }
    }
    (yield* EvlogLogger).set({ connect: { replaced: forgotten } });
    return forgotten;
  }
);
