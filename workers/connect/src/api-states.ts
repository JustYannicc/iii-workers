// Whether the APIs of an account's services are switched on at the provider (api.switch): one small
// read of each, after a sign-in, at Check now and in between. An account whose APIs are off signs in
// and answers who it is all the same, so nothing else tells. It is no check of the account: whatever
// a read is answered with, a 401 included, says nothing against its sign-in, nor that it works.
import { Clock, Effect, Option } from "effect";

import {
  accountsOf,
  boundOf,
  modifyAccount,
  onOf,
  sameAccount,
  sameKey,
  services,
  storedAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { apiStateIn, isApiOff } from "./api-off.ts";
import { send } from "./api.ts";
import type { ApiRequest, SentAnswer } from "./api.ts";
import { RED_AGAIN_MS } from "./check-retry.ts";
import { readByOwner } from "./contracts.ts";
import type { ApiSwitch, Service } from "./contracts.ts";
import { credentialOf } from "./credential-parts.ts";
import { Credentials } from "./credentials.ts";
import { refusalBody } from "./error-code.ts";
import { rereadPages } from "./pages-reread.ts";

type State = NonNullable<ReturnType<typeof apiStateIn>>;
type States = NonNullable<AccountRecord["api_states"]>;

/** Somebody may switch it on at any time, and the read costs nothing. */
const OFF_AGAIN_MS = RED_AGAIN_MS / 4;
/** Hardly anybody switches one off again, and a worker's request that finds it off says so at once. */
const ON_AGAIN_MS = 24 * RED_AGAIN_MS;
/** Nobody waits longer for one read: Check now ends only after them all. */
const PATIENCE = "5 seconds";
const AT_ONCE = 8;
/** Less than any caller of a request waits for its answer. */
const KEPT_WITHIN = "2 seconds";

interface Asked {
  readonly api: ApiSwitch;
  readonly service: Service;
}

/** The APIs an account needs, each once: of the services it has on, at the address it was turned on for. */
const neededBy = (
  known: readonly Service[],
  record: AccountRecord
): readonly Asked[] => {
  const on = onOf(record);
  const needed = new Map<string, Asked>();
  for (const service of known) {
    const { switch: api } = service.api;
    if (
      api !== undefined &&
      !needed.has(api.name) &&
      !readByOwner(service) &&
      (service.suite?.id ?? service.id) === record.service &&
      on[service.id] === boundOf(service)
    ) {
      needed.set(api.name, { api, service });
    }
  }
  return [...needed.values()];
};

// When each account's API was last asked without an answer that says either: an account's record
// says only what is known. Lost with the process, so it is asked at the next start.
const unsaid = new Map<string, number>();
const unsaidKey = (record: AccountRecord, name: string) =>
  `${record.service}/${record.account}/${credentialOf(record)}/${name}`;

const isDue = (record: AccountRecord, name: string, at: number): boolean => {
  const before = record.api_states?.[name];
  const times = [
    before === undefined ? undefined : Date.parse(before.at),
    unsaid.get(unsaidKey(record, name)),
  ];
  // One from later than now is from before the clock was set back, and says nothing of when.
  const last = Math.max(
    ...times.map((time) => (time === undefined || time > at ? -Infinity : time))
  );
  // One that did not say is asked again as soon as one that is off.
  const every =
    before !== undefined && before.off !== true ? ON_AGAIN_MS : OFF_AGAIN_MS;
  return at - last >= every;
};

/**
 * What is known of an account is never worth what it stands beside: a state store that fails while it
 * is kept loses it, and a request, a check or a round goes on.
 */
const orUnchanged = <E, R>(asking: Effect.Effect<boolean, E, R>) =>
  asking.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "whether an account's APIs are switched on was not kept",
        cause
      ).pipe(Effect.as(false))
    )
  );

type Known = States[string];

/** Two answers kept at once may each be a moment later than the other's now. */
const MOMENT_MS = 60_000;

/** What an API's entry becomes with an answer asked for `at`; undefined where it stays as it is. */
const withAnswer = (
  before: Known | undefined,
  state: State,
  { at, now }: { readonly at: number; readonly now: number }
): Known | "none" | undefined => {
  const kept = before === undefined ? -Infinity : Date.parse(before.at);
  // An answer asked for earlier takes nothing back that a later one said. One said well after now
  // was said before the clock was set back.
  if (kept > at && kept <= now + MOMENT_MS) {
    return undefined;
  }
  if (state === "unknown") {
    return before?.off === true ? "none" : undefined;
  }
  const said = new Date(at).toISOString();
  return state === "off" ? { at: said, off: true } : { at: said };
};

/** Keeps what was found while it is still the account and the sign-in that was asked. */
const keep = Effect.fnUntraced(function* keep(
  record: AccountRecord,
  found: ReadonlyMap<string, State>,
  askedAt: number
) {
  if (found.size === 0) {
    return false;
  }
  const times = { at: askedAt, now: yield* Clock.currentTimeMillis };
  const changed = yield* modifyAccount(record, (current) => {
    if (
      current.status !== "connected" ||
      !sameAccount(current, record) ||
      !sameKey(current, record) ||
      credentialOf(current) !== credentialOf(record)
    ) {
      return Option.none();
    }
    const states = new Map(Object.entries(current.api_states ?? {}));
    let differs = false;
    for (const [name, state] of found) {
      const next = withAnswer(states.get(name), state, times);
      if (next === "none") {
        states.delete(name);
      } else if (next !== undefined) {
        states.set(name, next);
      }
      differs ||= next !== undefined;
    }
    return differs
      ? Option.some({ ...current, api_states: Object.fromEntries(states) })
      : Option.none();
  });
  return Option.exists(changed, ({ after, before }) =>
    [...found.keys()].some(
      (name) => after.api_states?.[name]?.off !== before.api_states?.[name]?.off
    )
  );
});

/** One API's read. Sent as it is, not as the account (sendAs): there a 401 may end its sign-in. */
const askOne = (record: AccountRecord, { api, service }: Asked) =>
  Effect.gen(function* asking() {
    const token = yield* (yield* Credentials).trial(service, record);
    const answer = yield* send(service, token, { method: "GET", ...api.read });
    return apiStateIn(service, answer);
  }).pipe(
    Effect.timeout(PATIENCE),
    Effect.tapError(({ _tag: kind }) =>
      Effect.logDebug("an API could not be asked whether it is on", {
        api: api.name,
        kind,
      })
    ),
    Effect.orElseSucceed((): State | undefined => undefined)
  );

/**
 * Asks the APIs of an account's services, all of them or those that are due, and keeps what they
 * said. Whether anything a page shows changed.
 */
const askApis = Effect.fn("connect.askApis")(function* askApis(
  known: readonly Service[],
  record: AccountRecord,
  which: "all" | "due"
) {
  if (record.status !== "connected") {
    return false;
  }
  const millis = yield* Clock.currentTimeMillis;
  const wanted = neededBy(known, record).filter(
    ({ api }) => which === "all" || isDue(record, api.name, millis)
  );
  const found = new Map<string, State>();
  yield* Effect.forEach(
    wanted,
    (asked) =>
      askOne(record, asked).pipe(
        Effect.tap((state) =>
          Effect.sync(() => {
            const { name } = asked.api;
            if (state === "off" || state === "on") {
              unsaid.delete(unsaidKey(record, name));
            } else {
              unsaid.set(unsaidKey(record, name), millis);
            }
            if (state !== undefined) {
              found.set(name, state);
            }
          })
        )
      ),
    { concurrency: AT_ONCE, discard: true }
  );
  return yield* keep(record, found, millis);
});

/** The same for an account by its name, as it is stored now: right after a sign-in or a check. */
export const askApisOf = (
  named: Pick<AccountRecord, "account" | "service">,
  which: "all" | "due"
) =>
  Effect.gen(function* askingOne() {
    const [stored, known] = yield* Effect.all([
      storedAccount(named),
      services.list,
    ]);
    return Option.isSome(stored)
      ? yield* askApis(known, stored.value, which)
      : false;
  }).pipe(orUnchanged);

/** Asks what is due of every account. Whether anything a page shows changed. */
export const askDueApis = Effect.gen(function* askDueApis() {
  const known = yield* services.list;
  if (known.every(({ api }) => api.switch === undefined)) {
    return false;
  }
  const records = yield* accountsOf();
  const changed = yield* Effect.all(
    records.map((record) =>
      // One whose state cannot be kept leaves the others their turn.
      askApis(known, record, "due").pipe(orUnchanged)
    )
  );
  return changed.includes(true);
}).pipe(orUnchanged);

/**
 * What a worker's own request was answered with says the same: off at once, and on again where it was
 * off, which an open page then shows. On only by a success: a path the service does not know is
 * refused before it looks at the API.
 */
export const heedApi = (
  service: Service,
  record: AccountRecord,
  request: Pick<ApiRequest, "answer">,
  { body, status }: Pick<SentAnswer, "body" | "status">
) => {
  const { switch: api } = service.api;
  if (api === undefined) {
    return Effect.void;
  }
  const wasOff = record.api_states?.[api.name]?.off === true;
  const refusal = {
    body: status === 403 ? refusalBody(body, request.answer) : undefined,
    status,
  };
  const isOff = isApiOff(service, refusal);
  const works = status >= 200 && status < 300;
  if (isOff ? wasOff : !(works && wasOff)) {
    return Effect.void;
  }
  return Clock.currentTimeMillis.pipe(
    Effect.flatMap((at) =>
      keep(record, new Map([[api.name, isOff ? "off" : "on"]]), at)
    ),
    Effect.tap((changed) => (changed ? rereadPages : Effect.void)),
    // Nor does the answer wait for a store, or a page, that stays silent.
    Effect.timeout(KEPT_WITHIN),
    orUnchanged
  );
};
