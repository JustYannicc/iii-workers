// Renews a key before it ends, where its service can give a new one for the old (auth.renews):
// GitLab does it for a personal access token. The service ends the old key the moment it answers
// with the new one, so an answer that is lost costs the account its key. Hence:
//
// - only a key connect saved itself from a paste and nobody else may read, and that the service
//   calls by the name connect's own link gave it: one used elsewhere too would stop there;
// - the store is tried first, by writing the key it holds over itself;
// - that it is being tried is noted on the account before it is asked. It is never asked twice for
//   one key: a service may take that for theft and end every key that came from it;
// - the new key goes into the store under the same name before anything else happens.
//
// Whatever goes wrong before the answer leaves the key as it was, and its person is told of its end
// in time (ends.ts). The account says that a renewal is under way until its outcome is known: so
// when an answer is lost, or connect stops before the new key is saved, the service is asked
// whether the key still works, at once, at connect's next start and at every check until it says,
// and the page asks for a new key as soon as it does not.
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
  onOf,
  sameKey,
  services,
  suiteOf,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { send, sendAs, whoIs } from "./api.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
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
  at > now && at - now <= Math.min(MOST_AHEAD, (days * DAY) / 3);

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

/** Writes the new key over the old, trying for a minute: nothing else has it any more. */
const keep = Effect.fnUntraced(function* keep(
  name: string,
  next: Redacted.Redacted,
  before: Redacted.Redacted
) {
  const store = yield* TokenStore;
  return yield* store
    .write(name, next, Option.some(before))
    .pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }));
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
    record.key_revision !== undefined &&
    record.key_renewal_tried !== record.key_revision &&
    sameKey(record, found) &&
    (yield* connectsAlone(name))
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

/** Notes on the account that its key's renewal is asked for: whether it is noted. */
const noteTried = Effect.fnUntraced(function* noteTried(record: AccountRecord) {
  yield* updateAccount(record, (current) =>
    sameKey(current, record) && current.key_revision !== undefined
      ? {
          ...current,
          key_renewal_tried: current.key_revision,
          key_renewing: true,
        }
      : current
  );
  const noted = yield* findAccount(record.service, record.account);
  return (
    sameKey(noted, record) && noted.key_renewal_tried === record.key_revision
  );
});

/** The outcome of a renewal is known: the account no longer says that one is under way. */
const noteSettled = (record: AccountRecord) =>
  updateAccount(record, (current) =>
    sameKey(current, record)
      ? Struct.omit(current, ["key_renewing", "last_error"])
      : current
  );

/**
 * After a renewal whose outcome is not known: whether the key still works, asked of the service. One
 * it refuses is gone, and so is the new one. One that does not answer is asked again later.
 */
const settle = Effect.fnUntraced(function* settle(
  given: Service,
  found: AccountRecord
) {
  const record = yield* findAccount(suiteOf(given), found.account);
  const name = keyName(record.secret);
  if (
    record.key_renewing !== true ||
    record.status !== "connected" ||
    name === undefined
  ) {
    return;
  }
  const service = atSite(given, record.site);
  const held = yield* (yield* TokenStore).read(name);
  const who = Option.isNone(held)
    ? Option.none()
    : yield* whoIs(service, held.value).pipe(
        // No answer is one too: it is not known yet.
        Effect.orElseSucceed(() => Option.none())
      );
  if (Option.isSome(who) && who.value.status === 200) {
    yield* noteSettled(record);
    yield* Effect.logInfo("a key whose renewal was cut short still works");
    return;
  }
  if (Option.isNone(held) || (Option.isSome(who) && who.value.status === 401)) {
    yield* (yield* Credentials).broken(
      service,
      record,
      say("credentials.key-renewal-lost", { service: nameOf(service) })
    );
    yield* Effect.logWarning(
      "a key's renewal was cut short and the new key is lost; its account asks for another"
    );
    return;
  }
  // The page says so meanwhile, rather than that all is well.
  yield* updateAccount(record, (current) =>
    sameKey(current, record)
      ? {
          ...current,
          last_error: sayingOf(
            say("credentials.key-renewal-unknown", { service: nameOf(service) })
          ),
        }
      : current
  );
  yield* Effect.logWarning(
    "whether a key survived its renewal is not known yet; asked again at the next check"
  );
});

/** Asks for the new key, until the day given, and keeps it. */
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
    return "lost";
  }
  const { body, status } = answer.value;
  log.set({ connect: { key_renewal: status } });
  if (status >= 400 && status < 500) {
    return "refused";
  }
  const next = readNext(renews)(body);
  // An error of the service's own does not say whether it ended the old one.
  if (status < 200 || status > 299 || Option.isNone(next)) {
    return "lost";
  }
  const kept = yield* keep(name, Redacted.make(next.value.token), held).pipe(
    Effect.orElseSucceed(() => false)
  );
  if (!kept) {
    return "lost";
  }
  const end = Date.parse(next.value[renews.ends] ?? until);
  yield* updateAccount(record, (current) =>
    sameKey(current, record)
      ? {
          ...Struct.omit(current, ["key_renewing"]),
          began_at: new Date().toISOString(),
          key_ends_at: new Date(
            Number.isNaN(end) ? Date.parse(until) : end
          ).toISOString(),
          key_revision: crypto.randomUUID(),
        }
      : current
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
  if (Option.isNone(held) || !(yield* noteTried(record))) {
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
  } else if (ended === "refused") {
    yield* noteSettled(record);
    yield* Effect.logWarning(
      "a key could not be renewed; its person is told before it ends"
    );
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
    if (record.key_renewing === true && service !== undefined) {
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
