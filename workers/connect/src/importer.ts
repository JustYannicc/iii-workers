// Accounts signed in elsewhere, in another product, brought in so the person does not sign in
// again. Whoever exports one puts its refresh token in the secret store and names it here; the
// token only works with the OAuth app it was issued to, which must be the one set for the suite.
// It is renewed once, the service says who it is, and from then on it is an account like any
// other. No token passes through a call.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountIdOf,
  accountsOf,
  announceConnected,
  findSuite,
  membersOf,
  namedBy,
  now,
  onOf,
  boundOf,
  pageMarkOf,
  personConflict,
  someoneElses,
  publicAccount,
  setDefault,
  signInBinding,
  suiteName,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { sharesApp } from "./apart.ts";
import { identityBinding, whoIs } from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { canConnect } from "./connection-status.ts";
import { importAccount, isGitHubCli, isOAuth } from "./contracts.ts";
import type { OAuthService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { reconcileReviews } from "./declared-copies.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { askedOnly, askedScopes } from "./grant.ts";
import { keepSignIn } from "./keep-renewal.ts";
import { stillFree } from "./keys.ts";
import { clientsOf } from "./oauth-clients.ts";
import { OAuth, operatorFor } from "./oauth.ts";
import { ownPlace } from "./place.ts";
import { provedBy } from "./proof.ts";
import { reviewExtras } from "./review-scopes.ts";
import { codeOf, joined, nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import { IMPORT_PREFIX } from "./secret-names.ts";
import { keptChoice } from "./service-choice.ts";
import { atSite, siteOf } from "./sites.ts";
import { mayStart } from "./start-service.ts";
import { belongs, knownAmong } from "./suite-workers.ts";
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
  reason: Said
): SignInFailed => signInFailed(kind, reason);

/** The refresh token the export put in the store, read by reference. */
export const exported = Effect.fnUntraced(function* exported(
  reference: string,
  suite: string,
  account: string
) {
  const name = keyName(reference);
  // The reference is not said: a failure names no secret's name.
  if (name === undefined || !name.startsWith(IMPORT_PREFIX)) {
    return yield* refused("key", say("importer.not-export"));
  }
  yield* stillFree(reference, suite, account);
  // The refresh token goes to the service's token endpoint: only an export given to connect alone
  // is taken, as for a key. One that is not there is refused below, where it is read.
  if (yield* sharedBeyondConnect(name)) {
    return yield* refused("key", say("importer.shared"));
  }
  const value = yield* (yield* TokenStore).read(name).pipe(
    // The store's own message is iii's secrets worker's text, so only the fact is said.
    Effect.mapError(() => refused("key", say("importer.store-silent")))
  );
  return Option.isSome(value)
    ? { name, token: value.value }
    : yield* refused("key", say("importer.not-found"));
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
  token: Redacted.Redacted,
  clientRef: string
) =>
  Effect.gen(function* renewed() {
    const answer = yield* (yield* OAuth)
      .refresh({
        clientId: input.client_id,
        clientRef,
        refreshToken: token,
        service,
      })
      .pipe(
        // Both are connect's own failures (oauth.ts), their codes known ones or `unknown`.
        Effect.mapError((failure) =>
          refused(
            "service",
            failure._tag === "OAuthRejected"
              ? say("importer.no-longer-accepted", {
                  code: codeOf(failure.code),
                  suite: suiteNameOf(given),
                })
              : say("importer.unreachable", {
                  suite: suiteNameOf(given),
                  why: fromSaid(failure),
                })
          )
        )
      );
    if (Option.isNone(answer.refreshToken)) {
      if (given.auth.rotating_refresh_tokens === true) {
        return yield* refused(
          "service",
          say("importer.no-new-token", { suite: suiteNameOf(given) })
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
      // The references are not said: a failure names no secret's name.
      say("importer.renewed-not-kept")
    );
  }).pipe(Effect.uninterruptible);

/**
 * The service that stands for the suite an import names, and which services it may turn on by
 * itself: the one the call names, and those of the suite's own workers. A suite's name names no
 * service of it, whatever id one took, unless it is the suite's only one.
 */
export const importedAs = Effect.fnUntraced(function* importedAs(
  id: string,
  found: { readonly service: Service; readonly suite: string }
) {
  const members = yield* membersOf(found.suite);
  const known = yield* knownAmong(members);
  const isOwn = (member: Service) => belongs(member, known);
  const isNamed =
    found.service.id === id &&
    (id !== found.suite || members.length === 1 || isOwn(found.service));
  const own = members.find((member) => canConnect(member) && isOwn(member));
  return {
    isOwn,
    mayTurnOn: (member: Service) =>
      (isNamed && member.id === id) || isOwn(member),
    members,
    service: isNamed ? found.service : (own ?? found.service),
  };
});

/**
 * The services of the suite the import turns on: each whose scopes were granted, a product few
 * accounts need (opt_in) only when named or on already. Without granted scopes, the one named and
 * those on already.
 */
const turnedOn = (
  members: readonly OAuthService[],
  service: OAuthService,
  granted: readonly string[] | undefined,
  already: Readonly<Record<string, string>>
): OAuthService[] => {
  const onAlready = (member: OAuthService) =>
    member.id === service.id || Object.hasOwn(already, member.id);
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

/** A refresh token cannot establish the original sign-in identity. */
export const importNeedsSignIn = (service: OAuthService) =>
  service.identity?.from === undefined && !isGitHubCli(service)
    ? undefined
    : say("importer.id-token", { service: nameOf(service) });

/** Why a person's sign-in cannot be saved under a name, if it cannot (personConflict). */
const conflictOf = Effect.fnUntraced(function* conflictOf(
  records: readonly AccountRecord[],
  {
    account,
    person,
    site,
    suite,
  }: {
    readonly account: string;
    readonly person: string;
    readonly site: string | undefined;
    readonly suite: string;
  }
) {
  const conflict = personConflict(records, account, person, site);
  if (
    conflict !== undefined ||
    records.some((record) => record.account === account) ||
    !sharesApp(suite)
  ) {
    return conflict;
  }
  // The name is someone else's in a suite that shares this one's app.
  return (yield* someoneElses(suite, person, account))
    ? ({ kind: "wrong_person" } as const)
    : undefined;
});

export const importLive = implement(importAccount, (input) =>
  Effect.gen(function* importHandler() {
    const log = yield* EvlogLogger;
    const found = yield* findSuite(input.service, canConnect);
    yield* mayStart(found.service);
    const { suite } = found;
    const {
      isOwn,
      mayTurnOn,
      members: described,
      service: given,
    } = yield* importedAs(input.service, found);
    if (!isOAuth(given)) {
      return yield* refused(
        "not_set_up",
        say("importer.takes-key", { service: nameOf(given) })
      );
    }
    const blocked = importNeedsSignIn(given);
    if (blocked !== undefined) {
      return yield* refused("not_set_up", blocked);
    }
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, imported: true, service: given.id } });
    const others = yield* accountsOf(suite);
    const existing = others.find((record) => record.account === account);
    const already = existing === undefined ? {} : onOf(existing);
    const site = yield* siteOf(
      given,
      account,
      existing,
      input.site,
      yield* ownPlace
    );
    const service = atSite(given, site);
    // A refresh token works only with the app it was issued to, and that app's secret is the
    // operator's: one of the suite's clients must be it. The account binds to that client; an
    // import never sets or changes one.
    const operator = yield* operatorFor(service, { clientId: input.client_id });
    if (Option.isNone(operator)) {
      const none = (yield* clientsOf(suite)).clients.length === 0;
      return yield* refused(
        "not_set_up",
        say("importer.set-app", {
          has: say(none ? "importer.app-none" : "importer.app-another"),
          suite: suiteNameOf(given),
        })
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
      token,
      operator.value.client_ref
    );
    // A refusal from here on says where the renewed sign-in is when it is not the export.
    // The parked reference is not said, only how it is named from the export's.
    const where =
      parked === undefined || parked === name
        ? undefined
        : say("importer.parked");
    return yield* Effect.gen(function* afterRenewal() {
      // A service that keeps its refresh token sends none back: the exported one stays good.
      const kept = Option.isSome(tokens.refreshToken)
        ? tokens
        : { ...tokens, refreshToken: Option.some(token) };
      // What the sign-in turns on: every service of the suite whose scopes it was granted, or the
      // one named when the service does not say what it granted.
      const members = described
        .map((member) => atSite(member, site))
        .filter(
          (member): member is OAuthService =>
            isOAuth(member) &&
            (canConnect(member) || Object.hasOwn(already, member.id))
        );
      // What the answer says was granted is kept only where some service of the suite asks for it.
      const asked = members.flatMap((member) => askedScopes(member.auth));
      const scopes = tokens.scopes.pipe(
        Option.map((said) => askedOnly(said, asked))
      );
      const granted = Option.getOrUndefined(scopes);
      // Another worker's service is left for the person to turn on, and is not asked who they are.
      const on = turnedOn(
        members.filter(
          (member) => mayTurnOn(member) || Object.hasOwn(already, member.id)
        ),
        service,
        granted,
        already
      );
      const first =
        on.find((member) => canConnect(member) && isOwn(member)) ??
        on.find(canConnect) ??
        on[0];
      if (first === undefined) {
        return yield* refused(
          "service",
          say("importer.nothing-granted", { suite: suiteNameOf(given) })
        );
      }
      const answer = yield* whoIs(
        first,
        tokens.accessToken,
        input.client_id
      ).pipe(Effect.option);
      const identity = Option.getOrUndefined(Option.flatten(answer))?.identity;
      if (identity === undefined) {
        return yield* refused(
          "service",
          say("importer.no-identity", { suite: suiteNameOf(given) })
        );
      }
      const imported = yield* Effect.gen(function* saving() {
        // Read again: another sign-in or import may have finished meanwhile.
        const latest = yield* accountsOf(suite);
        const current = latest.find((record) => record.account === account);
        if (current !== undefined && current.site !== site) {
          return yield* refused(
            "site",
            // Neither the label nor the site is said.
            say("importer.other-site")
          );
        }
        const conflict = yield* conflictOf(latest, {
          account,
          person: identity.id,
          site,
          suite,
        });
        if (conflict !== undefined) {
          return yield* refused(
            conflict.kind,
            // No label and no identity is said: a label may have been made from an identity.
            conflict.kind === "wrong_person"
              ? say("importer.wrong-person")
              : say("importer.already-connected", { suite: suiteNameOf(given) })
          );
        }
        const credentials = yield* Credentials;
        const accountId = yield* accountIdOf(current);
        const { expiry: saved, written } = yield* credentials
          .save(
            suite,
            account,
            input.client_id,
            { ...kept, scopes },
            given.auth.rotating_refresh_tokens !== true,
            {
              accountId,
              existed: current !== undefined,
              extras: yield* reviewExtras(suite, tokens.scopes),
            }
          )
          .pipe(
            Effect.mapError(() =>
              refused(
                "store",
                // The reference is not said: a failure names no secret's name.
                say("importer.not-saved")
              )
            )
          );
        const at = yield* now;
        const record: AccountRecord = {
          account,
          account_id: accountId,
          checked_at: at,
          client_id: input.client_id,
          client_ref: operator.value.client_ref,
          connected_at: current?.connected_at ?? at,
          ...saved,
          identity,
          ...identityBinding(first),
          ...provedBy(first, at),
          ...signInBinding(service),
          ...labelsOf(input.labels, current),
          ...namedBy(current, input.account !== undefined),
          // An import is the page's alone (callers: "app"): what it brings in carries its mark.
          ...pageMarkOf(true),
          on: Object.fromEntries(
            on.map((member) => [member.id, boundOf(member)])
          ),
          // What the person left out before stays so, unless the import turned it on. What was on and
          // is not granted to it was withheld: nobody took it out. One not registered now was not
          // refused: nobody could ask for it.
          ...keptChoice(current, {
            asked: members.flatMap(({ id }) =>
              current !== undefined && Object.hasOwn(onOf(current), id)
                ? [id]
                : []
            ),
            on: on.map(({ id }) => id),
          }),
          renewed_at: at,
          scopes: granted ?? first.auth.scopes,
          service: suite,
          ...(site === undefined ? {} : { site }),
          status: "connected",
        };
        // Saved as any sign-in is, and its grant accepted once it is.
        yield* keepSignIn(
          {
            existing: current,
            grants: credentials,
            lostAs: "expired",
            renew: false,
            service: given,
            written,
          },
          record
        );
        if (latest.every((other) => other.account === account)) {
          yield* setDefault(suite, account);
        }
        return { at, record };
      }).pipe(oneInApp(suite));
      yield* reconcileReviews(suite);
      yield* announceConnected(suiteName(given), imported.record, imported.at);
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
        // The store's own message is iii's secrets worker's text, so only the fact is said.
        Effect.catch(() =>
          Effect.sync(() => {
            log.set({
              connect: {
                export_left: `${secretRef(parked ?? name)} could not be deleted: the secret store did not answer`,
              },
            });
          })
        )
      );
      log.set({ connect: { services: on.map((member) => member.id) } });
      return yield* publicAccount(imported.record);
    }).pipe(
      Effect.mapError((failure) =>
        // A SignInFailed here is one this import raised, in connect's words.
        failure._tag === "SignInFailed" && where !== undefined
          ? signInFailed(failure.kind, joined([fromSaid(failure), where]))
          : failure
      )
    );
  })
);
