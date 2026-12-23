// Renews a key before it ends, where its service can give a new one for the old (auth.renews):
// GitLab does it for a personal access token. The service ends the old key the moment it answers
// with the new one, so an answer that is lost costs the account its key. Hence:
//
// - only a key connect saved itself from a paste, that no other worker may read in the store, and
//   that the service calls by the name connect's own link gave it. That it is used nowhere else
//   nobody can tell: the form asks for it. One whose copy waits for its person's Allow stays too,
//   since a new key would take the copy back;
// - the store is tried first, by writing the key it holds over itself;
// - the account notes which key it is, by its fingerprint, before the service is asked, and only
//   the one that wrote the note asks: a second time with an ended key, and a service may take it
//   for theft and end every key that came from it;
// - the new key goes into the store under the same name before anything else happens. While the
//   store does not take it, connect holds it in memory and tries again at every check.
//
// Until the outcome is known the account says so (`key_renewal` without `settled`): after a lost
// answer, or when connect stopped before the new key was saved, the service is asked whether the
// key in the store works, at once, at connect's next start and at every check until it says, and
// the page asks for a new key as soon as it does not.
import {
  Clock,
  Effect,
  flow,
  Option,
  Redacted,
  Schedule,
  Schema,
  Struct,
} from "effect";
import { EvlogLogger } from "iii-effect";

import {
  accountsOf,
  findAccount,
  modifyAccount,
  onOf,
  sameKey,
  services,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { send, sendAs, whoIs } from "./api.ts";
import type { Service } from "./contracts.ts";
import { usedOnlyThroughCopy } from "./copy-only.ts";
import { Credentials } from "./credentials.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { bindings } from "./key-bindings-store.ts";
import { nameOf, say, sayingOf } from "./said.ts";
import { atSite } from "./sites.ts";
import { keyName, sharedBeyondConnect, TokenStore } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

const DAY = 86_400_000;
/** The longest before its end that a key is renewed; one with a short life in its last third. */
const MOST_AHEAD = 30 * DAY;
/** The longest life asked for: what GitLab takes unless whoever runs it says otherwise. */
const MOST_DAYS = 365;
/** From this hour it is the same day everywhere: a service counts the days in a zone of its own. */
const SAME_DAY_FROM = DAY / 2;

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

type Renews = NonNullable<
  Extract<Service["auth"], { readonly type: "api_key" }>["renews"]
>;

/** What the service says of a key: its name, when it ends, and for how many days it was given. */
const readSaid = ({ began, ends }: Renews) => {
  const read = Schema.decodeUnknownOption(
    Schema.Struct({
      [began]: Schema.NonEmptyString,
      [ends]: Schema.NonEmptyString,
      name: Schema.String,
    })
  );
  return flow(
    read,
    Option.map((fields) => {
      const to = Date.parse(String(fields[ends]));
      const days = Math.ceil((to - Date.parse(String(fields[began]))) / DAY);
      return { days, name: fields.name, to };
    }),
    Option.filter(({ days }) => days > 0)
  );
};

/** The new key, and the end the service gave it when it says one. */
const readNext = ({ ends }: Renews) =>
  Schema.decodeUnknownOption(
    Schema.Struct({
      [ends]: Schema.optionalKey(Schema.NullOr(Schema.String)),
      token: Schema.NonEmptyString,
    })
  );

const isDue = (at: number, days: number, now: number) =>
  at > now &&
  at - now <= Math.min(MOST_AHEAD, (days * DAY) / 3) &&
  now % DAY >= SAME_DAY_FROM;

/** A key connect saved itself, that no other worker may read: only such a one is renewed. */
const connectsAlone = Effect.fnUntraced(function* connectsAlone(name: string) {
  const own = Option.exists(
    yield* bindings.get(name),
    ({ kept, leaving, pending, purpose }) =>
      kept === true &&
      leaving === undefined &&
      pending === undefined &&
      purpose === undefined
  );
  return own && !(yield* sharedBeyondConnect(name));
});

/** New keys the store has not taken yet, by the name they belong under: nothing else has them. */
const unsaved = new Map<string, Redacted.Redacted>();

/** Writes the new key over the old: whether it is there. Never fails, and takes a minute at most. */
const keep = Effect.fnUntraced(function* keep(
  name: string,
  next: Redacted.Redacted
) {
  const store = yield* TokenStore;
  unsaved.set(name, next);
  const kept = yield* Effect.gen(function* write() {
    const there = yield* store.read(name);
    // A write whose answer was lost has landed all the same.
    return (
      Option.exists(
        there,
        (value) => Redacted.value(value) === Redacted.value(next)
      ) || (yield* store.write(name, next, there))
    );
  }).pipe(
    Effect.filterOrFail((done) => done),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
    Effect.timeout("1 minute"),
    Effect.orElseSucceed(() => false)
  );
  if (kept) {
    unsaved.delete(name);
  }
  return kept;
});

/** The account as it is now that it is this one's turn, if its key may be renewed at all. */
const renewable = Effect.fnUntraced(function* renewable(
  service: Service,
  found: AccountRecord
) {
  const record = yield* findAccount(suiteOf(service), found.account);
  const name = keyName(record.secret);
  return name !== undefined &&
    record.status === "connected" &&
    record.key_renewal === undefined &&
    sameKey(record, found) &&
    (yield* connectsAlone(name)) &&
    // Its copy was allowed for the key as it is: a new one would take the copy back.
    !(yield* usedOnlyThroughCopy(service))
    ? Option.some({ name, record })
    : Option.none();
});

/** The key held, if the store writes now: it is written over itself. */
const rehearsed = Effect.fnUntraced(function* rehearsed(name: string) {
  const store = yield* TokenStore;
  const held = yield* store.read(name);
  return Option.isSome(held) && (yield* store.write(name, held.value, held))
    ? held
    : Option.none();
});

/**
 * Notes on the account that this key's renewal is asked for: whether this call wrote the note. One
 * that is there already is another's, or an earlier try's, and nothing is asked then.
 */
const noteAsked = (record: AccountRecord, key: string) =>
  modifyAccount(record, (current) =>
    sameKey(current, record) && current.key_renewal === undefined
      ? Option.some({ ...current, key_renewal: { key } })
      : Option.none()
  ).pipe(Effect.map(Option.isSome));

/** Takes the note off: the service said that it did nothing, so the key may be tried again. */
const forgetAsked = (record: AccountRecord) =>
  updateAccount(record, (current) =>
    sameKey(current, record) ? Struct.omit(current, ["key_renewal"]) : current
  );

/** The account holds its new key: whatever was said of the old one is over. */
const noteRenewed = (
  record: AccountRecord,
  began: number,
  /** When the new key ends; the next check asks when it is not known. */
  ends?: number
) =>
  updateAccount(record, (current) => {
    if (!sameKey(current, record)) {
      return current;
    }
    const renewed = {
      ...Struct.omit(current, [
        "key_ends_at",
        "key_renewal",
        "last_error",
        "reason",
      ]),
      began_at: new Date(began).toISOString(),
      key_revision: crypto.randomUUID(),
      // A request with the old key may have been refused meanwhile.
      status: "connected" as const,
    };
    return ends === undefined
      ? renewed
      : { ...renewed, key_ends_at: new Date(ends).toISOString() };
  });

/** Whether the service takes the key: none while it does not say. */
const takes = (service: Service, key: Redacted.Redacted) =>
  whoIs(service, key).pipe(
    Effect.map(
      Option.flatMap(({ status }) => {
        if (status === 200) {
          return Option.some(true);
        }
        return status === 401 ? Option.some(false) : Option.none();
      })
    ),
    // Swallowed on purpose: no answer says nothing of the key.
    Effect.orElseSucceed(() => Option.none<boolean>())
  );

/** After a renewal whose outcome is not known: which key the account holds, and whether it works. */
const settle = Effect.fnUntraced(function* settle(
  given: Service,
  found: AccountRecord
) {
  const record = yield* findAccount(suiteOf(given), found.account);
  const { key_renewal: asked } = record;
  const name = keyName(record.secret);
  if (asked === undefined || asked.settled === true || name === undefined) {
    return;
  }
  const service = atSite(given, record.site);
  const waiting = unsaved.get(name);
  if (waiting !== undefined) {
    yield* keep(name, waiting);
  }
  const held = yield* (yield* TokenStore).read(name);
  const works = Option.isNone(held)
    ? Option.some(false)
    : yield* takes(service, held.value);
  const renewed =
    Option.isSome(held) && (yield* fingerprintOf(held.value)) !== asked.key;
  if (Option.contains(works, true)) {
    if (renewed) {
      yield* noteRenewed(record, yield* Clock.currentTimeMillis);
      yield* Effect.logInfo("a key was renewed before it ended");
      return;
    }
    yield* updateAccount(record, (current) =>
      sameKey(current, record)
        ? {
            ...Struct.omit(current, ["last_error"]),
            key_renewal: { ...asked, settled: true },
          }
        : current
    );
    yield* Effect.logWarning(
      "a key was not renewed and still works; its person is told before it ends"
    );
    return;
  }
  const called = nameOf(service);
  if (Option.contains(works, false) && !unsaved.has(name)) {
    yield* (yield* Credentials).broken(
      service,
      record,
      say("credentials.key-renewal-lost", { service: called })
    );
    yield* Effect.logWarning(
      "a renewed key was lost before it was saved; its account asks for another"
    );
    return;
  }
  // The page says so meanwhile, rather than that all is well.
  yield* updateAccount(record, (current) =>
    sameKey(current, record)
      ? {
          ...current,
          last_error: sayingOf(
            say("credentials.key-renewal-unknown", { service: called })
          ),
        }
      : current
  );
  yield* Effect.logWarning(
    "whether a key survived its renewal is not known yet; looked at again at the next check"
  );
});

/**
 * Asks for the new key, until the day given, and keeps it. `untouched`: the service said that it was
 * asked too often. `unclear`: anything else that is no new key in the store, a refusal too, since
 * what stands in front of a service refuses in its name.
 */
const asked = Effect.fnUntraced(function* asked(
  service: Service,
  renews: Renews,
  { name, record }: { readonly name: string; readonly record: AccountRecord },
  held: Redacted.Redacted,
  until: string
) {
  const log = yield* EvlogLogger;
  // Connect alone reads this answer, so nothing of it is withheld from it.
  const answer = yield* send(
    { ...service, api: { ...service.api, withhold: [] } },
    held,
    { body: { [renews.ends]: until }, method: "POST", path: renews.path },
    [],
    false
  ).pipe(Effect.option);
  if (Option.isNone(answer)) {
    return "unclear";
  }
  const { body, status } = answer.value;
  log.set({ connect: { key_renewal: status } });
  if (status === 429) {
    return "untouched";
  }
  const next = readNext(renews)(body);
  if (status < 200 || status > 299 || Option.isNone(next)) {
    return "unclear";
  }
  if (!(yield* keep(name, Redacted.make(next.value.token)))) {
    return "unclear";
  }
  const end = Date.parse(next.value[renews.ends] ?? until);
  yield* noteRenewed(
    record,
    yield* Clock.currentTimeMillis,
    Number.isNaN(end) ? undefined : end
  );
  return "renewed";
});

/** Renews one account's key if it is time. The suite's lock is held. */
const renewOne = Effect.fnUntraced(function* renewOne(
  given: Service,
  renews: Renews,
  found: AccountRecord
) {
  const own = yield* renewable(given, found);
  if (Option.isNone(own)) {
    return;
  }
  const { name, record } = own.value;
  const service = atSite(given, record.site);
  const now = yield* Clock.currentTimeMillis;
  const about = yield* sendAs(service, record, {
    method: "GET",
    path: renews.says,
  });
  const said = readSaid(renews)(about.body);
  if (
    about.status !== 200 ||
    Option.isNone(said) ||
    said.value.name !== renews.name ||
    !isDue(said.value.to, said.value.days, now)
  ) {
    return;
  }
  const held = yield* rehearsed(name);
  if (
    Option.isNone(held) ||
    !(yield* noteAsked(record, yield* fingerprintOf(held.value)))
  ) {
    return;
  }
  const until = dayOf(now + Math.min(said.value.days, MOST_DAYS) * DAY);
  // Nothing stops it halfway but connect's own end.
  const ended = yield* Effect.uninterruptible(
    asked(service, renews, own.value, held.value, until)
  );
  const log = yield* EvlogLogger;
  log.set({ connect: { key_renewed: ended } });
  if (ended === "renewed") {
    yield* Effect.logInfo("a key was renewed before it ended");
  } else if (ended === "untouched") {
    yield* forgetAsked(record);
  } else {
    yield* settle(given, record);
  }
});

/** The services whose keys are renewed, each with how. */
const renewingServices = services.list.pipe(
  Effect.map((known) =>
    known.flatMap((service) =>
      service.auth.type === "api_key" && service.auth.renews !== undefined
        ? [{ renews: service.auth.renews, service }]
        : []
    )
  )
);

/** Every renewal whose outcome is not known, at connect's start and at every check. Never fails. */
export const settleRenewals = Effect.gen(function* settleRenewals() {
  const known = yield* services.list;
  for (const record of yield* accountsOf()) {
    const service = known.find(
      (each) => suiteOf(each) === record.service && each.id in onOf(record)
    );
    if (
      record.key_renewal !== undefined &&
      record.key_renewal.settled !== true &&
      record.status === "connected" &&
      service !== undefined
    ) {
      yield* changingLinks(settle(service, record), service).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a key's renewal was not settled this round", cause)
        )
      );
    }
  }
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("the renewals to settle were not looked for", cause)
  )
);

/** At every scheduled check: renews the keys whose end is near. Never fails. */
export const renewKeys = Effect.gen(function* renewKeys() {
  const now = yield* Clock.currentTimeMillis;
  const renewing = yield* renewingServices;
  if (renewing.length === 0) {
    return;
  }
  for (const record of yield* accountsOf()) {
    const one = renewing.find(
      ({ service }) =>
        suiteOf(service) === record.service && service.id in onOf(record)
    );
    const at = Date.parse(record.key_ends_at ?? "");
    if (one !== undefined && at > now && at - now <= MOST_AHEAD) {
      yield* changingLinks(
        renewOne(one.service, one.renews, record),
        one.service
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a key was not renewed this round", cause)
        )
      );
    }
  }
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("the keys to renew were not looked for", cause)
  )
);
