// A person's secrets a service's requests may carry (inputs), and those an answer hands back
// (captures). A service declares each input and the paths it may go to; the person gives it on
// the Accounts page, and connect keeps it for itself alone under a name it derives. A request
// names an input, {"$input": name}, never a secret, and connect fills it in just before sending.
import { Effect, Option, Redacted, Schema } from "effect";

import { updateAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { DEFAULT_INPUT_BYTES, RequestRefused } from "./contracts.ts";
import type { Service, ServiceInput } from "./contracts.ts";
import { sharedBeyondConnect, TokenStore } from "./token-store.ts";

/** Where an account's input is kept: SERVICE_ACCOUNT_INPUT_NAME, as the console names secrets. */
export const inputSecret = (service: string, account: string, input: string) =>
  [service, account, "input", input]
    .join("_")
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");

/** How an account records a given input: the service it belongs to and its name, service:name. */
export const givenKey = (service: string, input: string) =>
  `${service}:${input}`;

/** The secret a recorded input is kept under, from its record. */
export const keptUnder = (account: string, given: string) => {
  const at = given.indexOf(":");
  return inputSecret(given.slice(0, at), account, given.slice(at + 1));
};

/** A JSON value, as a request's body and an answer are once parsed. */
export type Json = typeof Schema.Json.Type;
const readJson = Schema.decodeUnknownOption(Schema.Json);

const isMarker = Schema.is(Schema.Struct({ $input: Schema.String }));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.String);
const markerName = (value: Json | undefined): string | undefined =>
  isMarker(value) && Object.keys(value).length === 1 ? value.$input : undefined;

/** The marker that stands for an input in a body or an answer. */
export const marker = (name: string): Json => ({ $input: name });

/** The names of the inputs a body names, each once. */
export const namedInputs = (body: Json | undefined): readonly string[] => {
  const found = new Set<string>();
  const walk = (value: Json | undefined): void => {
    const named = markerName(value);
    if (named !== undefined) {
      found.add(named);
    } else if (isList(value)) {
      for (const item of value) {
        walk(item);
      }
    } else if (isObject(value)) {
      for (const item of Object.values(value)) {
        walk(item);
      }
    }
  };
  walk(body);
  return [...found];
};

/** The body with every marker of `values` replaced by its value. */
const filledIn = (body: Json, values: ReadonlyMap<string, string>): Json => {
  const named = markerName(body);
  if (named !== undefined) {
    return values.get(named) ?? body;
  }
  if (isList(body)) {
    return body.map((item) => filledIn(item, values));
  }
  if (isObject(body)) {
    return Object.fromEntries(
      Object.entries(body).map(([key, item]) => [key, filledIn(item, values)])
    );
  }
  return body;
};

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/** Why a file's base64 cannot be an input's value, if it cannot: not base64, or too large. */
export const whyNotFile = (input: ServiceInput, base64: string) => {
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) {
    return `${input.label} is not a file's bytes in base64`;
  }
  const bytes = Buffer.from(base64, "base64").byteLength;
  const most = input.max_bytes ?? DEFAULT_INPUT_BYTES;
  return bytes > most
    ? `${input.label} holds ${bytes} bytes; the most it may hold is ${most}`
    : undefined;
};

/** What a request carries once its inputs are filled in, and what to do after it is answered. */
export interface Filled<R> {
  readonly request: R;
  /** The values filled in, to blank in the answer. */
  readonly secrets: readonly Redacted.Redacted[];
  /** Inputs to forget once the request is answered with success. */
  readonly once: readonly string[];
}

const refuse = (service: Service, reason: string) =>
  new RequestRefused({ reason: `${service.name}: ${reason}` });

/** One input's value, or the refusal: declared, at this path, given, still connect's alone. */
const valueOf = Effect.fnUntraced(function* valueOf(
  service: Service,
  record: AccountRecord,
  path: string,
  name: string
) {
  const input = (service.api.inputs ?? []).find((each) => each.name === name);
  if (input === undefined) {
    return yield* refuse(service, `it declares no input ${name}`);
  }
  if (!input.paths.includes(path)) {
    return yield* refuse(service, `the input ${name} does not go to ${path}`);
  }
  const absent = refuse(
    service,
    `${input.label} is not given for ${record.account}: give it on the Accounts page`
  );
  if (!(record.inputs ?? []).includes(givenKey(service.id, name))) {
    return yield* absent;
  }
  const kept = inputSecret(service.id, record.account, name);
  if (yield* sharedBeyondConnect(kept)) {
    return yield* refuse(
      service,
      `${input.label} is no longer connect's alone: give it again on the Accounts page`
    );
  }
  const value = yield* (yield* TokenStore)
    .read(kept)
    .pipe(
      Effect.catchTag("TokenStoreFailed", () => Effect.succeed(Option.none()))
    );
  if (Option.isNone(value)) {
    return yield* absent;
  }
  const text = Redacted.value(value.value);
  const badFile = input.kind === "file" ? whyNotFile(input, text) : undefined;
  if (badFile !== undefined) {
    return yield* refuse(service, badFile);
  }
  return { once: input.once === true, text };
});

/**
 * Fills the inputs a request's body names, or refuses before anything is read or sent: an input
 * the service does not declare, a path that is not one of its templates, one the account has not
 * given, or whose secret another worker may read now.
 */
export const fillInputs = Effect.fnUntraced(function* fillInputs<
  R extends {
    readonly path: string;
    readonly body?: unknown;
    readonly url?: string;
    readonly answer?: "json" | "base64" | undefined;
  },
>(service: Service, record: AccountRecord, request: R) {
  // A body that is not JSON (bytes, nothing) holds no input.
  const body = Option.getOrUndefined(readJson(request.body));
  const names = namedInputs(body);
  const capturing = (service.api.captures ?? []).some(
    (capture) => capture.path === request.path
  );
  if (capturing && request.answer === "base64") {
    return yield* refuse(
      service,
      `${request.path} hands back a secret connect keeps, so its answer comes back as JSON only`
    );
  }
  if (names.length === 0 || body === undefined) {
    return { once: [], request, secrets: [] } satisfies Filled<R>;
  }
  if (request.url !== undefined) {
    return yield* refuse(service, "an input goes only to the service's API");
  }
  const values = new Map<string, string>();
  const once: string[] = [];
  for (const name of names) {
    const value = yield* valueOf(service, record, request.path, name);
    values.set(name, value.text);
    if (value.once) {
      once.push(name);
    }
  }
  return {
    once,
    request: { ...request, body: filledIn(body, values) },
    secrets: [...values.values()].map((value) => Redacted.make(value)),
  } satisfies Filled<R>;
});

const fieldAt = (body: Json, path: readonly string[]): Json | undefined => {
  let value: Json | undefined = body;
  for (const key of path) {
    value = isObject(value) ? value[key] : undefined;
  }
  return value;
};

const withField = (body: Json, path: readonly string[], next: Json): Json => {
  const [key, ...rest] = path;
  if (key === undefined || !isObject(body)) {
    return body;
  }
  const inner = body[key];
  const replaced =
    rest.length === 0 || inner === undefined
      ? next
      : withField(inner, rest, next);
  return Object.fromEntries([
    ...Object.entries(body).filter(([name]) => name !== key),
    [key, replaced],
  ]);
};

const SUCCESS = 200;
const PAST_SUCCESS = 300;
const succeeded = (status: number) =>
  status >= SUCCESS && status < PAST_SUCCESS;

/**
 * After an answer: a declared capture's field is kept as the account's input, connect its only
 * reader, and replaced by the marker; a `once` input carried by a request answered with success is
 * forgotten. Returns the body to pass on.
 */
export const afterAnswer = Effect.fnUntraced(function* afterAnswer(
  service: Service,
  record: AccountRecord,
  path: string,
  answer: { readonly status: number; readonly body: unknown },
  once: readonly string[]
) {
  if (!succeeded(answer.status)) {
    return answer.body;
  }
  const store = yield* TokenStore;
  for (const name of once) {
    yield* store
      .remove(inputSecret(service.id, record.account, name))
      .pipe(Effect.ignore);
    yield* updateAccount(record, (current) => ({
      ...current,
      inputs: (current.inputs ?? []).filter(
        (each) => each !== givenKey(service.id, name)
      ),
    }));
  }
  const captures = (service.api.captures ?? []).filter(
    (capture) => capture.path === path
  );
  let body = Option.getOrUndefined(readJson(answer.body));
  if (captures.length === 0 || body === undefined) {
    return answer.body;
  }
  for (const capture of captures) {
    const field = capture.field.split(".");
    const value = fieldAt(body, field);
    if (!isText(value)) {
      continue;
    }
    const kept = inputSecret(service.id, record.account, capture.input);
    const before = yield* store
      .read(kept)
      .pipe(
        Effect.catchTag("TokenStoreFailed", () => Effect.succeed(Option.none()))
      );
    yield* store.write(kept, Redacted.make(value), before).pipe(Effect.ignore);
    yield* updateAccount(record, (current) => ({
      ...current,
      inputs: [
        ...new Set([
          ...(current.inputs ?? []),
          givenKey(service.id, capture.input),
        ]),
      ],
    }));
    body = withField(body, field, marker(capture.input));
  }
  return body;
});

/** Why a description's inputs and captures cannot be taken, if they cannot. */
export const whyNotInputs = ({ api }: Service): string | undefined => {
  const names = new Set<string>();
  for (const input of api.inputs ?? []) {
    if (names.has(input.name)) {
      return `api.inputs names ${input.name} twice`;
    }
    names.add(input.name);
    if (input.paths.length === 0) {
      return `the input ${input.name} names no path it may go to`;
    }
    const bad = input.paths.find((path) => !path.startsWith("/"));
    if (bad !== undefined) {
      return `the input ${input.name}'s path ${bad} is not a path under ${api.base_url}`;
    }
    if (input.max_bytes !== undefined && input.kind !== "file") {
      return `the input ${input.name} is text; max_bytes is for a file`;
    }
  }
  const capture = (api.captures ?? []).find(
    (each) =>
      !names.has(each.input) || !each.path.startsWith("/") || each.field === ""
  );
  return capture === undefined
    ? undefined
    : `api.captures keeps ${capture.field} of ${capture.path} as ${capture.input}, which must be a declared input, at a path, from a named field`;
};

/** Deletes every input secret of an account: it is being removed. Never fails. */
export const forgetInputs = (record: AccountRecord) =>
  Effect.gen(function* forget() {
    const store = yield* TokenStore;
    for (const given of record.inputs ?? []) {
      yield* store.remove(keptUnder(record.account, given)).pipe(Effect.ignore);
    }
  });

/**
 * Moves every input secret of an account to its new name, written for connect alone before the old
 * one goes: never in neither place.
 */
export const moveInputs = (record: AccountRecord, to: string) =>
  Effect.gen(function* move() {
    const store = yield* TokenStore;
    for (const given of record.inputs ?? []) {
      const from = keptUnder(record.account, given);
      const value = yield* store.read(from);
      if (Option.isSome(value)) {
        const next = keptUnder(to, given);
        yield* store.write(next, value.value, yield* store.read(next));
        yield* store.remove(from);
      }
    }
  });
