// Accounts signed in elsewhere, in another product, brought in so the person does not sign in
// again. Whoever exports one puts its refresh token in the secret store and names it here; the
// token only works with the OAuth app it was issued to, which must be the one set for the suite.
// It is renewed once, the service says who it is, and from then on it is an account like any
// other. No token passes through a call.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  announceConnected,
  findSuite,
  membersOf,
  now,
  originOf,
  personConflict,
  publicAccount,
  saveAccount,
  setDefault,
  signInBinding,
  suiteName,
  publicUrl,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityBinding, whoIs } from "./api.ts";
import { importAccount, isOAuth, SignInFailed } from "./contracts.ts";
import type { OAuthService } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { stillFree } from "./keys.ts";
import { OAuth, operatorFor } from "./oauth.ts";
import { atSite, siteOf, placeOf } from "./sites.ts";
import {
  keyName,
  secretRef,
  TokenStore,
  sharedBeyondConnect,
} from "./token-store.ts";

const refused = (
  kind:
    | "not_set_up"
    | "key"
    | "service"
    | "store"
    | "site"
    | "wrong_person"
    | "already_connected",
  reason: string
) => new SignInFailed({ kind, reason });

// Only a secret made for the import is read as a refresh token, and deleted once connect has its
// own: never a key, a client secret or a token another worker reads.
export const IMPORT_PREFIX = "IMPORT_";

/** The refresh token the export put in the store, read by reference. */
export const exported = Effect.fnUntraced(function* exported(
  reference: string,
  suite: string,
  account: string
) {
  const name = keyName(reference);
  if (name === undefined || !name.startsWith(IMPORT_PREFIX)) {
    return yield* refused(
      "key",
      `${reference} is not an export: name it ${IMPORT_PREFIX}<something>, a secret made for this import.`
    );
  }
  yield* stillFree(reference, suite, account);
  // The refresh token goes to the service's token endpoint: only an export given to connect alone
  // is taken, as for a key. One that is not there is refused below, where it is read.
  if (yield* sharedBeyondConnect(name)) {
    return yield* refused(
      "key",
      `${reference} is not an export given to connect alone: keep it in the secret store with connect as its only reader.`
    );
  }
  const value = yield* (yield* TokenStore)
    .read(name)
    .pipe(
      Effect.mapError(({ message }) =>
        refused("key", `connect could not read ${reference}: ${message}`)
      )
    );
  return Option.isSome(value)
    ? { name, token: value.value }
    : yield* refused("key", `${reference} is not in the secret store.`);
});

/**
 * Renew the exported sign-in once. It spends a rotating refresh token, so the new one goes back
 * where the export was before anything else can fail: a refused import can be tried again.
 */
const renewExport = (
  given: OAuthService,
  service: OAuthService,
  input: { readonly client_id: string; readonly refresh_token: string },
  name: string,
  token: Redacted.Redacted
) =>
  Effect.gen(function* renewed() {
    const answer = yield* (yield* OAuth)
      .refresh({ clientId: input.client_id, refreshToken: token, service })
      .pipe(
        Effect.mapError((failure) =>
          refused(
            "service",
            failure._tag === "OAuthRejected"
              ? `${suiteName(given)} no longer accepts that sign-in (${failure.code}); it has to be signed in again.`
              : `${suiteName(given)} could not be reached to check the sign-in: ${failure.reason}`
          )
        )
      );
    if (Option.isNone(answer.refreshToken)) {
      if (given.auth.rotating_refresh_tokens === true) {
        return yield* refused(
          "service",
          `${suiteName(given)} renewed the sign-in without a new refresh token, and the one it replaced is spent.`
        );
      }
      return { answer, parked: undefined };
    }
    // Back where the export was; when that fails, or the export changed meanwhile, beside it.
    const store = yield* TokenStore;
    const fresh = answer.refreshToken.value;
    const put = (at: string, expected: Option.Option<Redacted.Redacted>) =>
      store.write(at, fresh, expected).pipe(Effect.orElseSucceed(() => false));
    if (yield* put(name, Option.some(token))) {
      return { answer, parked: name };
    }
    const aside = `${name}_RENEWED`;
    if (yield* put(aside, Option.none())) {
      // The export still holding the token this renewal spent is of no use to anyone: it goes.
      // One the exporter wrote again meanwhile holds something else, and stays.
      const left = yield* store
        .read(name)
        .pipe(Effect.orElseSucceed(Option.none));
      if (
        Option.isSome(left) &&
        Redacted.value(left.value) === Redacted.value(token) &&
        given.auth.rotating_refresh_tokens === true
      ) {
        yield* store.remove(name).pipe(Effect.ignore);
      }
      return { answer, parked: aside };
    }
    return yield* refused(
      "store",
      `The sign-in was renewed, but its new refresh token could not be kept in ${input.refresh_token} or ${secretRef(aside)}; it has to be signed in again.`
    );
  }).pipe(Effect.uninterruptible);

/**
 * The services of the suite the import turns on: each whose scopes were granted, a product few
 * accounts need (opt_in) only when named or on already. Without granted scopes, the one named and
 * those on already.
 */
const turnedOn = (
  members: readonly OAuthService[],
  service: OAuthService,
  granted: readonly string[] | undefined,
  existing: AccountRecord | undefined
): OAuthService[] => {
  const onAlready = (member: OAuthService) =>
    member.id === service.id || existing?.on?.[member.id] !== undefined;
  return members.filter((member) =>
    granted === undefined
      ? onAlready(member)
      : (member.opt_in !== true || onAlready(member)) &&
        member.auth.scopes.every((scope) => granted.includes(scope))
  );
};

/** The labels given, else the ones the account has. */
const labelsOf = (
  given: readonly string[] | undefined,
  current: AccountRecord | undefined
): { readonly labels?: string[] } => {
  if (given !== undefined) {
    return { labels: [...new Set(given)].toSorted() };
  }
  return current?.labels === undefined ? {} : { labels: [...current.labels] };
};

export const importLive = implement(importAccount, (input) =>
  Effect.gen(function* importHandler() {
    const log = yield* EvlogLogger;
    const { service: given, suite } = yield* findSuite(input.service);
    if (!isOAuth(given)) {
      return yield* refused(
        "not_set_up",
        `${given.name} is connected with a key, not a sign-in: use connect::accounts::link.`
      );
    }
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, imported: true, service: given.id } });
    const others = yield* accountsOf(suite);
    const existing = others.find((record) => record.account === account);
    const site = yield* siteOf(
      given,
      account,
      existing,
      input.site,
      placeOf(yield* publicUrl)
    );
    const service = atSite(given, site);
    // A refresh token works only with the app it was issued to, and that app's secret is the
    // operator's: the two must be the same.
    const operator = yield* operatorFor(service);
    if (
      Option.isNone(operator) ||
      operator.value.client_id !== input.client_id
    ) {
      return yield* refused(
        "not_set_up",
        `Set the OAuth app this sign-in was issued to with connect::clients::set first; ${suiteName(given)} has ${Option.isNone(operator) ? "none" : "another"} here.`
      );
    }
    const { name, token } = yield* exported(
      input.refresh_token,
      suite,
      account
    );
    const store = yield* TokenStore;
    const { answer: tokens, parked } = yield* renewExport(
      given,
      service,
      input,
      name,
      token
    );
    // A refusal from here on says where the renewed sign-in is when it is not the export.
    const where =
      parked === undefined || parked === name
        ? ""
        : ` The renewed sign-in is kept in ${secretRef(parked)}: import from there.`;
    return yield* Effect.gen(function* afterRenewal() {
      // A service that keeps its refresh token sends none back: the exported one stays good.
      const kept = Option.isSome(tokens.refreshToken)
        ? tokens
        : { ...tokens, refreshToken: Option.some(token) };
      // What the sign-in turns on: every service of the suite whose scopes it was granted, or the
      // one named when the service does not say what it granted.
      const members = (yield* membersOf(suite))
        .map((member) => atSite(member, site))
        .filter((member): member is OAuthService => isOAuth(member));
      const granted = Option.getOrUndefined(tokens.scopes);
      const on = turnedOn(members, service, granted, existing);
      const [first] = on;
      if (first === undefined) {
        return yield* refused(
          "service",
          `That sign-in was not granted what any ${suiteName(given)} service here needs.`
        );
      }
      const answer = yield* whoIs(
        first,
        tokens.accessToken,
        input.client_id
      ).pipe(
        Effect.mapError(() =>
          refused("service", `${suiteName(given)} would not say who signed in.`)
        )
      );
      const identity = Option.getOrUndefined(answer)?.identity;
      if (identity === undefined) {
        return yield* refused(
          "service",
          `${suiteName(given)} would not say who signed in.`
        );
      }
      // Read again: another sign-in or import may have finished meanwhile.
      const latest = yield* accountsOf(suite);
      const current = latest.find((record) => record.account === account);
      if (current !== undefined && current.site !== site) {
        return yield* refused(
          "site",
          `"${account}" is connected to ${current.site ?? "another address"} now. Give this one a name of its own.`
        );
      }
      const conflict = personConflict(latest, account, identity.id, site);
      if (conflict !== undefined) {
        return yield* refused(
          conflict.kind,
          conflict.kind === "wrong_person"
            ? `"${account}" is ${conflict.record.identity.name}; this sign-in is ${identity.name}'s.`
            : `${identity.name} is already connected as "${conflict.record.account}".`
        );
      }
      const saved = yield* (yield* Credentials)
        .save(
          suite,
          account,
          input.client_id,
          kept,
          given.auth.rotating_refresh_tokens !== true
        )
        .pipe(
          Effect.mapError(() =>
            refused(
              "store",
              `The sign-in could not be saved here; ${input.refresh_token} still holds it, so the import can be tried again.`
            )
          )
        );
      const at = yield* now;
      const record: AccountRecord = {
        account,
        checked_at: at,
        client_id: input.client_id,
        connected_at: current?.connected_at ?? at,
        ...saved,
        identity,
        ...identityBinding(first),
        ...signInBinding(service),
        ...labelsOf(input.labels, current),
        on: Object.fromEntries(
          on.map((member) => [member.id, originOf(member.api.base_url)])
        ),
        renewed_at: at,
        scopes: granted ?? first.auth.scopes,
        service: suite,
        ...(site === undefined ? {} : { site }),
        status: "connected",
      };
      yield* saveAccount(record);
      if (latest.every((other) => other.account === account)) {
        yield* setDefault(suite, account);
      }
      yield* announceConnected(suiteName(given), record, at);
      // The imported copy has done its job; connect keeps its own.
      // An export left beside the parked copy still holding what was read goes too; one written
      // again meanwhile stays.
      if (parked !== undefined && parked !== name) {
        const left = yield* store
          .read(name)
          .pipe(Effect.orElseSucceed(Option.none));
        if (
          Option.isSome(left) &&
          Redacted.value(left.value) === Redacted.value(token)
        ) {
          yield* store.remove(name).pipe(Effect.ignore);
        }
      }
      yield* store.remove(parked ?? name).pipe(
        Effect.catch(({ message }) =>
          Effect.sync(() => {
            log.set({
              connect: {
                export_left: `${secretRef(parked ?? name)} could not be deleted: ${message}`,
              },
            });
          })
        )
      );
      log.set({ connect: { services: on.map((member) => member.id) } });
      return yield* publicAccount(record);
    }).pipe(
      Effect.mapError((failure) =>
        failure._tag === "SignInFailed" && where !== ""
          ? new SignInFailed({
              kind: failure.kind,
              reason: `${failure.reason}${where}`,
            })
          : failure
      )
    );
  })
);
