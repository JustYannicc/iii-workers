// What a service may have handed to a stock worker, and what stands in the way. A service only
// proposes a delivery; these are the rules a person's allow is checked against, each time.
import { Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";

import {
  accountFor,
  accountsOf,
  services,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import { configurationGet, configurationList } from "./callees.ts";
import { readByOwner } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { copyOnlyRefusal, usedOnlyThroughCopy } from "./copy-only.ts";
import { acceptedFor, declaredNames } from "./declared-entries.ts";
import { overlap, patternOf } from "./declared-names.ts";
import { operatorClients } from "./oauth.ts";
import { Operator } from "./operator.ts";
import { IMPORT_PREFIX } from "./secret-names.ts";
import { keyName, secretRef } from "./token-store.ts";

/** What a delivery hands over: whose sign-in, to whom, under which name. */
export const TargetSchema = Schema.Struct({
  account: Schema.String,
  secret: Schema.String,
  suite: Schema.String,
  worker: Schema.String,
});
export type Target = typeof TargetSchema.Type;

export const sameTarget = (a: Target, b: Target) =>
  a.suite === b.suite &&
  a.account === b.account &&
  a.worker === b.worker &&
  a.secret === b.secret;

const ACCOUNT = "{ACCOUNT}";

/** Whether a service's delivery is one secret per account of its suite. */
export const perAccount = (service: Service) =>
  service.deliver?.secret.includes(ACCOUNT) === true;

/** The secret's name for an account: its name in capitals, every other character as _. */
export const secretFor = (template: string, account: string) =>
  template.replaceAll(
    ACCOUNT,
    account.toUpperCase().replaceAll(/[^A-Z0-9]/gu, "_")
  );

/** Where a delivery is kept: by service, and by account when it is one per account. */
export const deliveryKey = (service: string, account: string, each: boolean) =>
  each ? `${service}:${account}` : service;

/**
 * What a service proposes for an account (one per account), or for the account it names or the
 * suite's default; none when it proposes nothing. A declared service proposes nothing a person
 * allows: its declaration hands its credential over itself (declared-copies.ts), and a delivery a
 * person allowed before is taken back.
 */
export const proposalOf = Effect.fn("connect.proposalOf")(function* proposalOf(
  service: Service,
  account?: string
) {
  const proposed = service.deliver;
  if (
    proposed === undefined ||
    (yield* acceptedFor(service.id)) !== undefined
  ) {
    return Option.none<Target & { readonly suiteName: string }>();
  }
  const suite = suiteOf(service);
  const whose = perAccount(service)
    ? (account ?? (yield* accountFor(suite, undefined)))
    : yield* accountFor(suite, proposed.account);
  return Option.some({
    account: whose,
    secret: secretFor(proposed.secret, whose),
    suite,
    suiteName: suiteName(service),
    worker: proposed.worker,
  });
});

/** Whether the operator lets this service hand its credential to this worker (CONNECT_DELIVER_TO). */
export const readerAllowed = Effect.fn("connect.readerAllowed")(
  function* readerAllowed(service: string, worker: string) {
    const { deliverTo } = yield* Operator;
    return (deliverTo[service] ?? []).includes(worker);
  }
);

/** The engine's settings entries as stored, read once for a page or a run of checks. */
export interface SettingsRead {
  readonly entries: readonly { readonly id: string; readonly text: string }[];
  /** Entries that could not be read: what they name is unknown. */
  readonly unreadable: readonly string[];
}

/** Every settings entry as stored; one that cannot be read is listed as such, not fatal. */
export const readSettings = Effect.fn("connect.readSettings")(
  function* readSettings() {
    const { configurations } = yield* call(configurationList, {});
    const read = yield* Effect.forEach(
      configurations,
      ({ id }) =>
        call(configurationGet, { id, raw: true })
          .pipe(
            Effect.map(({ value }) => ({
              id,
              text: JSON.stringify(value ?? null),
            }))
          )
          .pipe(saidOnce(`Reading the settings entry ${id}`)),
      { concurrency: 8 }
    );
    return {
      entries: read.flatMap((each) => Option.toArray(each)),
      unreadable: configurations
        .filter((_, at) => Option.isNone(read[at] ?? Option.none()))
        .map(({ id }) => id),
    } satisfies SettingsRead;
  }
);

const REFERENCE = /secret:\/\/(?<name>[A-Za-z_][A-Za-z0-9_.-]*)/gu;

/**
 * Every `secret://NAME` a settings value names, at any depth and anywhere inside a string: read
 * from the value written out again, where no character of a reference is escaped.
 */
const namesIn = (text: string): string[] =>
  [...text.matchAll(REFERENCE)].flatMap((match) =>
    match.groups?.name === undefined ? [] : [match.groups.name]
  );

/** The entries that name this secret anywhere in their value, as a stock worker's setting does. */
const bindingsIn = (read: SettingsRead, secret: string) =>
  read.entries
    .filter((entry) => {
      try {
        return namesIn(JSON.stringify(JSON.parse(entry.text))).includes(secret);
      } catch {
        return entry.text.includes(`secret://${secret}`);
      }
    })
    .map((entry) => entry.id)
    .toSorted();

/** Whether a settings entry is the worker's own: its name, or Compose's default-<name>. */
const ownEntry = (worker: string) => (entry: string) =>
  entry === worker || entry === `default-${worker}`;

const refuse = (why: string, unreadable = false) => ({
  bindings: Array.of<string>(),
  unreadable,
  why: Option.some(why),
});

/**
 * What needs no settings: a reader the operator lists for this service (CONNECT_DELIVER_TO), and a name that
 * is neither connect's own nor a key, an app's secret or an import. Some(reason) when it fails.
 */
export const checkBasics = Effect.fn("connect.checkBasics")(
  function* checkBasics(service: string, target: Target) {
    // Only the owner may use this credential through auth::get_token. No delivery is
    // allowed, and one allowed before is taken back.
    const described = yield* services.get(service);
    if (
      Option.isSome(described) &&
      (yield* usedOnlyThroughCopy(described.value))
    ) {
      return Option.some(copyOnlyRefusal(described.value).reason);
    }
    if (Option.isSome(described) && readByOwner(described.value)) {
      const { auth, name } = described.value;
      return Option.some(
        auth.type === "client_credentials"
          ? `Only ${name}'s own worker can use this client. Connect mints tokens for it and never hands out the client secret.`
          : `${name}'s key is read by its own worker alone, so it is handed to no other.`
      );
    }
    // A name a declared copy could be is whoever runs the engine's.
    const declared = (yield* declaredNames()).some(({ pattern }) =>
      overlap(pattern, patternOf(target.secret))
    );
    if (declared) {
      return Option.some("That name is reserved for a declared copy.");
    }
    if (!(yield* readerAllowed(service, target.worker))) {
      return Option.some(
        `${target.worker} is not a worker ${service} may hand its credential to (CONNECT_DELIVER_TO, set by whoever runs the engine).`
      );
    }
    const reference = secretRef(target.secret);
    const taken = yield* nameTaken(target.secret);
    if (taken === "connect") {
      return Option.some(`${reference} is a name connect keeps for itself.`);
    }
    return taken === "key"
      ? Option.some(`${reference} already holds a key or an app's secret.`)
      : Option.none<string>();
  }
);

/**
 * Whether a name may hold a copy of a credential: not one connect keeps for itself (a sign-in,
 * an import), and not one that holds an account's key or an OAuth app's secret.
 */
export const nameTaken = Effect.fn("connect.nameTaken")(function* nameTaken(
  secret: string
) {
  const reference = secretRef(secret);
  if (keyName(reference) === undefined || secret.startsWith(IMPORT_PREFIX)) {
    return "connect" as const;
  }
  const clients = yield* operatorClients.list;
  const linked = yield* accountsOf();
  return clients.some((client) => client.client_secret === reference) ||
    linked.some((record) => record.secret === reference)
    ? ("key" as const)
    : undefined;
});

/**
 * Why this delivery cannot be allowed, if it cannot; and the settings entries that read the
 * secret, which the person sees and allows together with it.
 * - what checkBasics refuses;
 * - a name another worker's settings already read: the service could plant a value there;
 * - settings that cannot all be read: what they name is unknown, so nothing is allowed.
 * `read` is the settings as read once for the page or the run; read now when not given.
 */
export const checkDelivery = Effect.fn("connect.checkDelivery")(
  function* checkDelivery(
    service: string,
    target: Target,
    given?: SettingsRead
  ) {
    const basic = yield* checkBasics(service, target);
    if (Option.isSome(basic)) {
      return refuse(basic.value);
    }
    const reference = secretRef(target.secret);
    const read =
      given ?? Option.getOrUndefined(yield* readSettings().pipe(Effect.option));
    if (read === undefined) {
      return refuse(
        `connect could not read the engine's settings to check which workers read ${reference}.`,
        true
      );
    }
    // Another worker reading it, among what could be read, is refused whatever else is unknown.
    const bindings = bindingsIn(read, target.secret);
    const others = bindings.filter((entry) => !ownEntry(target.worker)(entry));
    if (others.length > 0) {
      return refuse(
        `${reference} is what ${others.join(", ")} read${others.length === 1 ? "s" : ""}: choose a name of its own for ${target.worker}.`
      );
    }
    if (read.unreadable.length > 0) {
      return refuse(
        `connect could not read every settings entry of the engine (${read.unreadable.join(", ")}) to check which workers read ${reference}.`,
        true
      );
    }
    return { bindings, unreadable: false, why: Option.none<string>() };
  }
);
