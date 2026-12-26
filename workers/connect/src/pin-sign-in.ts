// A sign-in by a code (auth.type "pin"), as Plex's link is: connect asks the service for a code,
// shows it with the service's link, and asks for the token in the background every few seconds
// until the person confirms the code there, the code runs out, or the sign-in's time is up. The
// token goes to the token store and nowhere else; one sign-in turns on every service of the suite.
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { Context as ContextType } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { sayingChanges } from "iii-effect";

import {
  accountIdOf,
  accountsOf,
  announceConnected,
  membersOf,
  namedBy,
  now,
  onOf,
  boundOf,
  personConflict,
  publicUrl,
  renewalWidens,
  setDefault,
  signInUrl,
  storedAccount,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import { AnswerNamesTrusted, readAnswerJson } from "./answer-json.ts";
import {
  identityBinding,
  manual,
  readCapped,
  untrustedAnswer,
  urlOf,
  whoIs,
  withClientId,
} from "./api.ts";
import { oneInApp } from "./app-lock.ts";
import { Attempts } from "./attempts.ts";
import type { Progress } from "./attempts.ts";
import { attemptUri } from "./callback.ts";
import { canConnect } from "./connection-status.ts";
import { AnswerTooLarge, isPin } from "./contracts.ts";
import type { PinService, Service, SignInFailed } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { checkSoon } from "./first-checks.ts";
import { at, isNumber, textAt } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";
import {
  accountStartedOn,
  changedSince,
  keepSignIn,
  madeMeanwhile,
} from "./keep-renewal.ts";
import { provedBy } from "./proof.ts";
import { collection } from "./records.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import {
  crashedAsNotSaved,
  savedAfterwards,
  whileSaving,
} from "./saving-sign-in.ts";
import { stillLeftOut } from "./service-choice.ts";
import { ownerOf } from "./service-owners.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { mayStart } from "./start-service.ts";
import { traceWithoutUrl } from "./traced.ts";

/** Where a sign-in by code is: waiting for the person, finished, or given up. */
export type PinState =
  | {
      readonly _tag: "Waiting";
      readonly name: string;
      /** The service the sign-in started from, as the person reads it. */
      readonly service: string;
      readonly code: string;
      readonly link: string;
      /** Where the code is confirmed: the link's origin. */
      readonly address: string;
    }
  | {
      readonly _tag: "Done";
      readonly name: string;
      readonly record: AccountRecord;
    }
  | { readonly _tag: "Failed"; readonly name: string; readonly reason: string };

/**
 * What a sign-in by code turns on: every service it signs in, each at its own address, but those
 * the person left out of the account, unless it was started for one. A renewal turns on nothing
 * the account did not have, even a service its worker registered since.
 */
const turnedOn = (
  members: readonly PinService[],
  existing: AccountRecord | undefined,
  { renew, started }: { readonly renew: boolean; readonly started: string }
) =>
  Object.fromEntries(
    members.flatMap((member) =>
      (!renew &&
        canConnect(member) &&
        (member.id === started ||
          existing?.left_out?.includes(member.id) !== true)) ||
      (existing !== undefined && Object.hasOwn(onOf(existing), member.id))
        ? [[member.id, boundOf(member)]]
        : []
    )
  );

// A waiting member may be the only one that knows who signed in. Ask it only
// for an account that already has it on.
const identityService = Effect.fnUntraced(function* identityService(
  members: readonly PinService[],
  suite: string,
  account: string
) {
  const identities = members.filter((member) => member.identity !== undefined);
  const ready = identities.find(canConnect);
  if (ready !== undefined || identities.length === 0) {
    return ready;
  }
  const held = yield* storedAccount({ account, service: suite });
  if (Option.isNone(held)) {
    return;
  }
  const on = onOf(held.value);
  return identities.find((member) => Object.hasOwn(on, member.id));
});

/** Whether a renewal finds the account gone or the service off: nothing it may save. */
const renewalGone = (
  renew: boolean,
  existing: AccountRecord | undefined,
  service: string
) => renew && renewalWidens(existing, [service]);

/**
 * Why a sign-in by code can no longer save for the account it started on, if it cannot: a renewal
 * finds its account gone or the service off (renewalGone), the account under the name is no
 * longer the one it started on (changedSince), or the person took the service out of it since,
 * which is their later word.
 */
const lostSince = (
  renew: boolean,
  startedOn: string | undefined,
  existing: AccountRecord | undefined,
  service: string,
  suite: ReturnType<typeof suiteNameOf>,
  leftOutThen: string | undefined
) => {
  if (renewalGone(renew, existing, service)) {
    return say("sign-in.renew-widens", { suite });
  }
  const out = leftOutNow(existing, service);
  return changedSince(startedOn, existing) ||
    (out !== undefined && out !== leftOutThen)
    ? say(renew ? "sign-in.renewal-lost" : "sign-in.account-changed", {
        suite,
      })
    : undefined;
};

/**
 * What says that a service is left out of an account now: the mark of the time it was taken out
 * (service-choice.ts), or its id for one from before marks. Nothing when it is not left out.
 */
const leftOutNow = (existing: AccountRecord | undefined, service: string) =>
  existing?.left_out?.includes(service) === true
    ? (existing.left_out_marks?.[service] ?? service)
    : undefined;

/** Where the service sends the person back to a sign-in's own page, a renewal still one. */
const ownPageOf = (address: string, attempt: string) => {
  const page = new URL(address);
  page.searchParams.set("pin", attempt);
  return page.href;
};

interface Attempt {
  readonly progress: Progress;
  expiresAt: number;
  /** A renewal: what is saved keeps to what the account has on (save). */
  readonly renew: boolean;
  /** The suite and account it signs in, so one account has one code waiting at a time (begin). */
  readonly key: string;
  /** Whether its service was left out of the account when it started, and since when (leftOutNow). */
  readonly leftOutThen: string | undefined;
  /** The account id of the account under the name when it started, if one was. */
  readonly startedOn: string | undefined;
  state: PinState;
}

/** Sign-ins by code in progress at once. */
const MOST_ATTEMPTS = 50;
/** Seconds between asks for the token, unless the service says: Plex asks for about one a second. */
const POLL_SECONDS = 2;
/** The largest answer to a code's start or poll that is read: these are a few hundred bytes. */
const MOST_BYTES = 64 * 1024;

/** The id connect sends as itself to services signed in to by code, made once per install. */
const clients = collection("connect.pin_client", Schema.String);
const CLIENT_KEY = "install";

export interface PinSignInsCalls {
  /** Start a sign-in and return its id, to read its state by. */
  readonly begin: (
    service: Service,
    account: string,
    /** Whether the name was given rather than made by connect (`named` on a new account). */
    named?: boolean,
    /** A renewal of the account: it turns on nothing it does not have (save). */
    renew?: boolean,
    /** Its row on Connections shows the code: the service sends the person back there. */
    onRow?: boolean
  ) => Effect.Effect<string, SignInFailed, AccountsEnv | CurrentSettings>;
  /** Where a sign-in is, or none when it is unknown or long finished. */
  readonly state: (id: string) => Effect.Effect<PinState | undefined>;
}

export class PinSignIns extends Context.Service<PinSignIns, PinSignInsCalls>()(
  "connect/PinSignIns"
) {}

const refused = signInFailed;

/** How long the code page outlives its code, so that its next reload still finds how it ended. */
const PAGE_OUTLIVES_MS = 60_000;

/** The longest wait between asks when the service says to slow down. */
const MOST_WAIT_SECONDS = 60;

/** Fills a template's {name} placeholders, each value URL-encoded. */
const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replaceAll(/\{(?<name>\w+)\}/gu, (whole, name: string) =>
    Object.hasOwn(values, name) ? encodeURIComponent(values[name] ?? "") : whole
  );

/**
 * One exchange with the service about the code: its status, its answer as JSON (read as every
 * service answer is; one connect cannot read with certainty fails the exchange), and how long it
 * asks to be left alone. Its path is the description's template, filled here with `values`; the
 * span records the template alone, so neither the code's id nor the code (which a poll's query
 * may carry) reaches a trace.
 */
const exchange = Effect.fnUntraced(function* exchange(
  service: PinService,
  clientId: string,
  method: "GET" | "POST",
  template: string,
  values: Readonly<Record<string, string>>,
  query: Readonly<Record<string, string>> | undefined
) {
  const client = yield* HttpClient.HttpClient;
  // The code is asked for where the sign-in lives, which may be another origin than the API's.
  const where: PinService =
    service.auth.origin === undefined
      ? service
      : { ...service, api: { ...service.api, base_url: service.auth.origin } };
  const url = yield* urlOf(where, {
    method,
    path: fill(template, values),
    query,
  });
  const response = yield* traceWithoutUrl(
    method,
    template,
    manual(
      client.execute(
        HttpClientRequest.make(method)(url).pipe(
          HttpClientRequest.setHeaders(
            withClientId(service, clientId).api.headers ?? {}
          ),
          HttpClientRequest.acceptJson
        )
      )
    )
  ).pipe(Effect.timeout("30 seconds"));
  const bytes = yield* readCapped(
    response,
    MOST_BYTES,
    (size) =>
      new AnswerTooLarge({ bytes: size, most: MOST_BYTES, service: service.id })
  );
  const read = readAnswerJson(
    bytes.toString("utf-8"),
    Option.getOrUndefined(yield* AnswerNamesTrusted)
  );
  if ("unread" in read && read.unread === "untrusted") {
    return yield* untrustedAnswer(service);
  }
  const after = Number(response.headers["retry-after"] ?? Number.NaN);
  return {
    json: "json" in read ? read.json : undefined,
    retryAfter: Number.isFinite(after) && after > 0 ? after : undefined,
    status: response.status,
  };
});

export const pinSignInsLive: Layer.Layer<
  PinSignIns,
  never,
  Attempts | Credentials | HttpClient.HttpClient | AccountsEnv | CurrentSettings
> = Layer.effect(
  PinSignIns,
  Effect.gen(function* pinSignIns() {
    const credentials = yield* Credentials;
    const http = yield* HttpClient.HttpClient;
    const scope = yield* Effect.scope;
    // The polls outlive the request that started them, so they run with the worker's own services.
    const env: ContextType.Context<AccountsEnv | CurrentSettings> =
      yield* Effect.context<AccountsEnv | CurrentSettings>();
    const states = yield* Attempts;
    const attempts = new Map<string, Attempt>();

    const tidy = (moment: number) => {
      for (const [id, attempt] of attempts) {
        if (attempt.expiresAt <= moment) {
          attempts.delete(id);
        }
      }
    };

    /** This install's client id: made by the first sign-in, kept in state, the same ever after. */
    const clientId = Effect.gen(function* clientIdOf() {
      const kept = yield* clients.get(CLIENT_KEY);
      if (Option.isSome(kept)) {
        return kept.value;
      }
      yield* clients.create(CLIENT_KEY, crypto.randomUUID());
      const made = yield* clients.get(CLIENT_KEY);
      return Option.isSome(made)
        ? made.value
        : yield* refused("store", say("pin-sign-in.no-client"));
    });

    /** Save the account the person just confirmed, as an OAuth sign-in's is saved. */
    const save = Effect.fnUntraced(function* save(
      service: PinService,
      account: string,
      named: boolean,
      client: string,
      token: Redacted.Redacted,
      renew: boolean,
      { leftOutThen, startedOn }: Pick<Attempt, "leftOutThen" | "startedOn">
    ) {
      const suite = suiteOf(service);
      const name = suiteNameOf(service);
      // Every service of the suite that signs in the same way, and that the worker of the
      // service the person started from owns, is turned on by this one sign-in. One another
      // worker put in the suite stays off: nobody chose to give it the token.
      const owner = yield* ownerOf(service.id);
      const members: PinService[] = [service];
      for (const member of yield* membersOf(suite)) {
        if (
          isPin(member) &&
          member.id !== service.id &&
          Option.isSome(owner) &&
          Option.contains(yield* ownerOf(member.id), owner.value)
        ) {
          members.push(member);
        }
      }
      const asked = yield* identityService(members, suite, account);
      const answer =
        asked === undefined
          ? Option.none()
          : yield* whoIs(asked, token, client).pipe(
              Effect.mapError(() =>
                refused(
                  "service",
                  say("pin-sign-in.no-identity", { suite: name })
                )
              )
            );
      const identity = Option.getOrUndefined(answer)?.identity;
      if (asked === undefined || identity === undefined) {
        return yield* refused(
          "service",
          say("pin-sign-in.would-not-say", { suite: name })
        );
      }
      // One at a time: a second sign-in for the account sees what the first made of it.
      const made = yield* Effect.gen(function* saving() {
        const others = yield* accountsOf(suite);
        const existing = others.find((record) => record.account === account);
        const theirs = madeMeanwhile(
          { on: [service], startedOn },
          existing,
          (record) => record.identity.id === identity.id
        );
        if (theirs !== undefined) {
          return { first: false, record: theirs, saved: undefined };
        }
        // A renewal keeps to what the account has on, and needs the account: it may have been
        // removed while the code waited.
        const lost = lostSince(
          renew,
          startedOn,
          existing,
          service.id,
          name,
          leftOutThen
        );
        if (lost !== undefined) {
          return yield* refused("not_set_up", lost);
        }
        const conflict = personConflict(
          others,
          account,
          identity.id,
          undefined
        );
        if (conflict?.kind === "wrong_person") {
          return yield* refused(
            "wrong_person",
            // No identity and no label is said: either may be the service's own words.
            say("pin-sign-in.wrong-person", { suite: name })
          );
        }
        if (conflict?.kind === "already_connected") {
          return yield* refused(
            "already_connected",
            say("pin-sign-in.already-connected", { suite: name })
          );
        }
        const accountId = yield* accountIdOf(existing);
        const { expiry: saved, written } = yield* credentials
          .save(
            suite,
            account,
            client,
            {
              accessToken: token,
              expiresIn: Option.none(),
              refreshToken: Option.none(),
              scopes: Option.none(),
            },
            false,
            { accountId, existed: existing !== undefined }
          )
          .pipe(
            Effect.mapError(() =>
              refused("store", say("pin-sign-in.not-saved"))
            )
          );
        const connectedNow = yield* now;
        const on = turnedOn(members, existing, { renew, started: service.id });
        const fresh: AccountRecord = {
          account,
          account_id: accountId,
          checked_at: connectedNow,
          client_id: client,
          began_at: connectedNow,
          connected_at: existing?.connected_at ?? connectedNow,
          ...saved,
          identity,
          ...identityBinding(asked),
          ...provedBy(asked, connectedNow),
          ...namedBy(existing, named),
          // Each service's token goes only to the address it was turned on for.
          on,
          ...stillLeftOut(existing, Object.keys(on)),
          renewed_at: connectedNow,
          scopes: [],
          service: suite,
          status: "connected",
        };
        // A name signed in again keeps the labels a person gave it.
        const record =
          existing?.labels === undefined
            ? fresh
            : { ...fresh, labels: existing.labels };
        // A renewal goes in only while the account is still the one it was checked against.
        yield* keepSignIn(
          {
            existing,
            grants: credentials,
            lostAs: "not_set_up",
            renew,
            service,
            written,
          },
          record
        );
        return { first: others.length === 0, record, saved: connectedNow };
      }).pipe(oneInApp(suite));
      const { first, record, saved: savedAt } = made;
      if (savedAt === undefined) {
        // Another sign-in's token is the one kept: a check of the account says whether it works.
        yield* checkSoon(record);
        return record;
      }
      yield* savedAfterwards(
        Effect.gen(function* afterwards() {
          if (first) {
            yield* setDefault(suite, account);
          }
          yield* announceConnected(suiteName(service), record, savedAt, "");
        })
      );
      return record;
    });

    /** Ask for the token every few seconds until the person confirms the code or it runs out. */
    const wait = (
      attempt: Attempt,
      service: PinService,
      account: string,
      named: boolean,
      client: string,
      pin: { readonly id: string; readonly code: string },
      seconds: number
    ) =>
      Effect.gen(function* waiting() {
        const { auth } = service;
        const query = Object.fromEntries(
          Object.entries(auth.poll.query ?? {}).map(([key, value]) => [
            key,
            value.replaceAll("{code}", pin.code),
          ])
        );
        const every = auth.poll.every_seconds ?? POLL_SECONDS;
        let pause = every;
        for (;;) {
          yield* Effect.sleep(`${pause} seconds`);
          const polled = yield* exchange(
            service,
            client,
            "GET",
            auth.poll.path,
            { id: pin.id },
            query
          ).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            // A poll that does not get through is said once while it keeps failing the same way,
            // and asked again; the code's time still counts.
            // Said by kind only: a failure's message can hold the poll's address, which holds the
            // code's id and the code.
            sayingChanges(
              `asking ${suiteName(service)} whether the code was confirmed`,
              { say: "kind" }
            ),
            Effect.option
          );
          if (Option.isNone(polled)) {
            continue;
          }
          const { json, retryAfter, status } = polled.value;
          // Asked to slow down: as long as the service says, else twice as long, up to a minute.
          pause =
            status === 429
              ? Math.min(retryAfter ?? pause * 2, MOST_WAIT_SECONDS)
              : every;
          if (status === 401 || status === 403) {
            return yield* refused(
              "declined",
              say("pin-sign-in.declined", { suite: suiteNameOf(service) })
            );
          }
          if (status === 404 || status === 410) {
            return yield* refused(
              "expired",
              say("pin-sign-in.expired", { suite: suiteNameOf(service) })
            );
          }
          const token =
            json === undefined ? undefined : textAt(json, auth.token);
          if (status >= 200 && status < 300 && token !== undefined) {
            return Redacted.make(token);
          }
        }
      }).pipe(
        Effect.timeout(`${seconds} seconds`),
        // The code's time limits the asking. A code confirmed in time is saved, however long it takes.
        Effect.flatMap((token) =>
          whileSaving(
            attempt,
            save(service, account, named, client, token, attempt.renew, attempt)
          )
        ),
        crashedAsNotSaved(refused("store", say("pin-sign-in.not-saved"))),
        Effect.matchEffect({
          onFailure: (failure) =>
            // The row hears of the end first: whoever then sees it here finds it ended there too.
            Effect.gen(function* failed() {
              const reason =
                failure._tag === "SignInFailed"
                  ? fromSaid(failure)
                  : say("pin-sign-in.expired", { suite: suiteNameOf(service) });
              yield* attempt.progress.failed(reason);
              attempt.state = {
                _tag: "Failed",
                name: suiteName(service),
                reason: reason.text,
              };
            }),
          onSuccess: (record) =>
            Effect.gen(function* done() {
              yield* attempt.progress.done(record.account);
              attempt.state = {
                _tag: "Done",
                name: suiteName(service),
                record,
              };
            }),
        })
      );

    return PinSignIns.of({
      begin: Effect.fn("pinSignIn.begin")(function* begin(
        given,
        account,
        named = false,
        renew = false,
        onRow = false
      ) {
        yield* mayStart(given);
        if (!isPin(given)) {
          return yield* refused(
            "not_set_up",
            say("pin-sign-in.not-pin", { service: nameOf(given) })
          );
        }
        const moment = yield* Clock.currentTimeMillis;
        tidy(moment);
        // Read first: what is taken out while the code is asked for counts as later.
        const leftOutThen = leftOutNow(
          Option.getOrUndefined(
            yield* storedAccount({ account, service: suiteOf(given) })
          ),
          given.id
        );
        // One code waits per account: starting again shows the one already waiting.
        // A renewal and a sign-in that may turn more on never share a waiting code.
        // Nor does one for a service the person left out: only its own code turns it on.
        // Nor do a row and connect's own page: the service sends the person back to one of them.
        const key = [suiteOf(given), account, leftOutThen, renew, onRow].join(
          "\u0000"
        );
        for (const [id, waiting] of attempts) {
          if (waiting.key === key && waiting.state._tag === "Waiting") {
            return id;
          }
        }
        if (attempts.size >= MOST_ATTEMPTS) {
          return yield* refused("busy", say("pin-sign-in.busy"));
        }
        const client = yield* clientId;
        const { auth } = given;
        const unreachable = refused(
          "service",
          say("pin-sign-in.not-started", { suite: suiteNameOf(given) })
        );
        const started = yield* exchange(
          given,
          client,
          "POST",
          auth.start.path,
          {},
          auth.start.query
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.tapError((failure) =>
            Effect.logWarning(`sign-in by code not started: ${failure._tag}`)
          ),
          Effect.mapError(() => unreachable)
        );
        const answer: Json | undefined = started.json;
        const id = answer === undefined ? undefined : textAt(answer, auth.id);
        const code =
          answer === undefined ? undefined : textAt(answer, auth.code);
        if (
          started.status < 200 ||
          started.status >= 300 ||
          id === undefined ||
          code === undefined
        ) {
          yield* Effect.logWarning(
            `sign-in by code not started: status ${started.status}`
          );
          return yield* unreachable;
        }
        const lifetime =
          auth.expires_in === undefined || answer === undefined
            ? undefined
            : at(answer, auth.expires_in);
        const { sign_in_minutes: minutes } = yield* settings.get;
        const seconds = Math.min(
          minutes * 60,
          isNumber(lifetime) && lifetime > 0 ? lifetime : minutes * 60
        );
        const attemptId = crypto.randomUUID();
        const base = yield* publicUrl;
        const back = onRow
          ? attemptUri(base, attemptId)
          : ownPageOf(
              signInUrl(base, given.id, account, undefined, named, renew),
              attemptId
            );
        // The account it starts on: a consent for it never signs in another made since.
        const startedOn = yield* accountStartedOn(suiteOf(given), account);
        // Counted from the code, as the wait for it is: the service may have taken a while to give it.
        const codeAt = yield* Clock.currentTimeMillis;
        const expiresAt =
          codeAt + Math.max(minutes * 60, seconds) * 1000 + PAGE_OUTLIVES_MS;
        const attempt: Attempt = {
          expiresAt,
          progress: yield* states.start(given.id, expiresAt, attemptId, {
            timeout: say("pin-sign-in.expired", { suite: suiteNameOf(given) }),
          }),
          startedOn,
          leftOutThen,
          renew,
          key,
          state: {
            _tag: "Waiting",
            address: new URL(auth.link).origin,
            code,
            link: fill(auth.link, {
              client,
              code,
              product: auth.product,
              return: back,
            }),
            name: suiteName(given),
            service: given.name,
          },
        };
        attempts.set(attemptId, attempt);
        yield* wait(
          attempt,
          given,
          account,
          named,
          client,
          { code, id },
          seconds
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideContext(env),
          Effect.forkIn(scope)
        );
        return attemptId;
      }),
      state: (id) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((moment) => {
            tidy(moment);
            return attempts.get(id)?.state;
          })
        ),
    });
  })
);
