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
//   store does not take it, connect holds it in memory and tries again at every check;
// - the account is renewed only once the service has answered to the new key.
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
  accountAt,
  accountsOf,
  announceConnected,
  modifyAccount,
  onOf,
  sameKey,
  services,
  suiteName,
  suiteOf,
  updateAccount,
  workedNow,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { send, sendAs, whoIs } from "./api.ts";
import type { Service } from "./contracts.ts";
import { usedOnlyThroughCopy } from "./copy-only.ts";
import { Credentials } from "./credentials.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { bindings } from "./key-bindings-store.ts";
import { noteKeyEnd } from "./key-end.ts";
import { rereadPages } from "./pages-reread.ts";
import { KEY_REPLACING } from "./proof.ts";
import { nameOf, say, sayingOf } from "./said.ts";
import { atSite } from "./sites.ts";
import { keyName, sharedBeyondConnect, TokenStore } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

const DAY = 86_400_000;
/** The longest before its end that a key is renewed; one with a short life in its last third. */
const MOST_AHEAD = 30 * DAY;
/** The longest life asked for: what GitLab takes unless whoever runs it says otherwise. */
const MOST_DAYS = 365;
/** From this hour the day in UTC has begun everywhere: a service counts days in a zone of its own. */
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
      const life = (to - Date.parse(String(fields[began]))) / DAY;
      // What is less than the longest a service takes may be the longest this one takes: its days
      // begin in a zone of its own, so it is asked for one fewer rather than one too many.
      const days = life > MOST_DAYS - 1 ? MOST_DAYS : Math.floor(life);
      return { days, name: fields.name, to };
    }),
    Option.filter(({ days }) => days > 0)
  );
};

/** The new key in the service's answer. */
const readNext = Schema.decodeUnknownOption(
  Schema.Struct({ token: Schema.NonEmptyString })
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

/**
 * Writes the new key over the one it replaces, known by its fingerprint: whether it is there. Never
 * over any other, which somebody put there since: then the new one is given up. Never fails, and
 * takes a minute at most.
 */
const keep = Effect.fnUntraced(function* keep(
  name: string,
  next: Redacted.Redacted,
  replaces: string
) {
  const store = yield* TokenStore;
  unsaved.set(name, next);
  const outcome = yield* Effect.gen(function* write() {
    const there = yield* store.read(name);
    if (Option.isSome(there)) {
      // A write whose answer was lost has landed all the same.
      if (Redacted.value(there.value) === Redacted.value(next)) {
        return "kept" as const;
      }
      if ((yield* fingerprintOf(there.value)) !== replaces) {
        return "other" as const;
      }
    }
    return (yield* store.write(name, next, there)) ? "kept" : "refused";
  }).pipe(
    Effect.filterOrFail((done) => done !== "refused"),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
    Effect.timeout("1 minute"),
    Effect.orElseSucceed(() => "refused" as const)
  );
  if (outcome !== "refused") {
    unsaved.delete(name);
  }
  return outcome === "kept";
});

/** The account as it is now that it is this one's turn, if its key may be renewed at all. */
const renewable = Effect.fnUntraced(function* renewable(
  service: Service,
  found: AccountRecord
) {
  const record = yield* accountAt(suiteOf(service), found.account);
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

/** Why an account asks for its person when its key was refused: over once it holds another. */
const REFUSED = new Set([
  "api.renewed-refused",
  "check.launch-refused",
  "credentials.key-refused",
  "credentials.key-refused-first-use",
  "credentials.key-renewal-lost",
]);

const askedForItsKey = ({ reason, status }: AccountRecord) =>
  status === "needs_sign_in" && reason !== undefined && REFUSED.has(reason.id);

/**
 * The account holds its new key, which the service has just answered to: what was said of the old
 * one is over, its proof too. One that asks for its person for another cause goes on doing so.
 */
const noteRenewed = Effect.fnUntraced(function* noteRenewed(
  service: Service,
  record: AccountRecord
) {
  const at = new Date(yield* Clock.currentTimeMillis).toISOString();
  const changed = yield* modifyAccount(record, (current) => {
    if (!sameKey(current, record)) {
      return Option.none();
    }
    const renewed = workedNow(
      {
        ...Struct.omit(current, [
          "key_ends_at",
          "key_renewal",
          "key_worked_at",
          "overruled_at",
          "used_at",
        ]),
        began_at: at,
        checked_at: at,
        key_revision: crypto.randomUUID(),
      },
      service,
      at
    );
    return Option.some(
      askedForItsKey(current)
        ? { ...Struct.omit(renewed, ["reason"]), status: "connected" as const }
        : renewed
    );
  });
  if (Option.isNone(changed)) {
    return;
  }
  const { after, before } = changed.value;
  yield* Effect.logInfo("a key was renewed before it ended");
  yield* askedForItsKey(before)
    ? announceConnected(suiteName(service), after, at)
    : rereadPages;
  yield* noteKeyEnd(service, after);
});

/**
 * Whether the service takes the account's key as the store holds it now: none while nobody can say.
 * It is sent as any request sends it, so never to an address the account was not connected at.
 */
const takes = (service: Service, record: AccountRecord) =>
  Effect.gen(function* taken() {
    const key = yield* (yield* Credentials).trial(service, record);
    const who = yield* whoIs(service, key);
    const status = Option.isSome(who) ? who.value.status : undefined;
    if (status === 200) {
      return Option.some(true);
    }
    return status === 401 ? Option.some(false) : Option.none<boolean>();
  }).pipe(
    // Swallowed on purpose: no answer says nothing of the key.
    Effect.orElseSucceed(() => Option.none<boolean>())
  );

/** Which key the store holds under the name, by its fingerprint: none while it does not say. */
const heldNow = (name: string) =>
  Effect.gen(function* looked() {
    const held = yield* (yield* TokenStore).read(name);
    return Option.some(
      Option.isSome(held) ? yield* fingerprintOf(held.value) : "nothing"
    );
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** The account has no key that works: it asks for another, in words of its own when the new one is gone. */
const noteLost = Effect.fnUntraced(function* noteLost(
  service: Service,
  record: AccountRecord,
  /** The new key is in the store, and the service refuses it. */
  isHeld: boolean
) {
  const why = say(
    isHeld ? "credentials.key-refused" : "credentials.key-renewal-lost",
    { service: nameOf(service) }
  );
  yield* (yield* Credentials).broken(service, record, why);
  yield* updateAccount(record, (current) => {
    if (!sameKey(current, record) || current.key_renewal === undefined) {
      return current;
    }
    const settled = {
      ...Struct.omit(current, ["last_error"]),
      key_renewal: { ...current.key_renewal, settled: true as const },
    };
    // A request may have been refused first, and said only that.
    return askedForItsKey(current)
      ? { ...settled, reason: sayingOf(why) }
      : settled;
  });
  yield* Effect.logWarning(
    isHeld
      ? "a renewed key is refused; its account asks for another"
      : "a renewed key was lost before it was saved; its account asks for another"
  );
});

/** The key was not renewed and works on: its person is told of its end in time. */
const noteKept = Effect.fnUntraced(function* noteKept(record: AccountRecord) {
  yield* updateAccount(record, (current) =>
    sameKey(current, record) && current.key_renewal !== undefined
      ? {
          ...Struct.omit(current, ["last_error"]),
          key_renewal: { ...current.key_renewal, settled: true },
        }
      : current
  );
  yield* Effect.logWarning(
    "a key was not renewed and still works; its person is told before it ends"
  );
});

/** What became of the key is not known: the page says so meanwhile, not that all is well. */
const noteUnknown = Effect.fnUntraced(function* noteUnknown(
  service: Service,
  record: AccountRecord
) {
  yield* updateAccount(record, (current) =>
    sameKey(current, record)
      ? {
          ...current,
          last_error: sayingOf(
            say(KEY_REPLACING, { service: nameOf(service) })
          ),
        }
      : current
  );
  yield* Effect.logWarning(
    "what became of a key's renewal is not known yet; looked at again at the next check"
  );
});

/** After a renewal whose outcome is not known: which key the account holds, and whether it works. */
const settle = Effect.fnUntraced(function* settle(
  given: Service,
  found: AccountRecord,
  /** It was asked for just now: the service may still be at it, and the store was tried already. */
  justAsked: boolean
) {
  const record = yield* accountAt(suiteOf(given), found.account);
  const { key_renewal: note } = record;
  const name = keyName(record.secret);
  if (note === undefined || note.settled === true || name === undefined) {
    return;
  }
  const service = atSite(given, record.site);
  const waiting = unsaved.get(name);
  if (waiting !== undefined && !justAsked) {
    yield* keep(name, waiting, note.key);
  }
  const held = yield* heldNow(name);
  const works = Option.contains(held, "nothing")
    ? Option.some(false)
    : yield* takes(service, record);
  if (Option.isNone(held) || Option.isNone(works) || unsaved.has(name)) {
    yield* noteUnknown(service, record);
  } else if (!works.value) {
    const isNew = held.value !== "nothing" && held.value !== note.key;
    // A service may not know its new key yet: the first refusal decides nothing.
    yield* isNew && justAsked
      ? noteUnknown(service, record)
      : noteLost(service, record, isNew);
  } else if (held.value !== note.key) {
    yield* noteRenewed(service, record);
  } else if (justAsked) {
    yield* noteUnknown(service, record);
  } else {
    yield* noteKept(record);
  }
});

/**
 * Asks for the new key, until the day given, and keeps it: `kept`. `untouched`: the service said that it was
 * asked too often. `unclear`: anything else that is no new key in the store, a refusal too, since
 * what stands in front of a service refuses in its name.
 */
const asked = Effect.fnUntraced(function* asked(
  service: Service,
  renews: Renews,
  name: string,
  held: Redacted.Redacted,
  replaces: string,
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
  const next = readNext(body);
  if (status < 200 || status > 299 || Option.isNone(next)) {
    return "unclear";
  }
  if (!(yield* keep(name, Redacted.make(next.value.token), replaces))) {
    return "unclear";
  }
  return "kept";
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
  const until = dayOf(now + Math.min(said.value.days, MOST_DAYS) * DAY);
  // One that would end the same day gains nothing: such a short one is left to end.
  if (Date.parse(until) <= said.value.to) {
    return;
  }
  const held = yield* rehearsed(name);
  if (Option.isNone(held)) {
    return;
  }
  const replaces = yield* fingerprintOf(held.value);
  if (!(yield* noteAsked(record, replaces))) {
    return;
  }
  // Nothing stops it halfway but connect's own end.
  const ended = yield* Effect.uninterruptible(
    asked(service, renews, name, held.value, replaces, until)
  );
  const log = yield* EvlogLogger;
  log.set({ connect: { key_renewed: ended } });
  yield* ended === "untouched"
    ? forgetAsked(record)
    : settle(given, record, true);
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
      service !== undefined
    ) {
      yield* changingLinks(settle(service, record, false), service).pipe(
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
