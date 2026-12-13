// A person's secrets a service's requests may carry (inputs), and those an answer hands back
// (captures). A service declares each input, the paths it may go to and the exact places in each
// body it fills (JSON pointers); the person gives it on the Accounts page, and connect keeps it for
// itself alone under a name it derives. A request names an input, {"$input": name}, never a
// secret, and connect fills it in just before sending, only where the input says it goes: a marker
// anywhere else, such as inside free-form data a caller passed, is refused unsent.
import { Effect, Option, Redacted, Schema } from "effect";

import { accountsOf, updateAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { DEFAULT_INPUT_BYTES, RequestRefused } from "./contracts.ts";
import type { Service, ServiceInput } from "./contracts.ts";
import {
  fitsEveryAccount,
  inputSecret,
  MOST_SECRET_NAME,
} from "./input-names.ts";
import {
  sharedBeyondConnect,
  TokenStore,
  TokenStoreFailed,
} from "./token-store.ts";

export { inputSecret } from "./input-names.ts";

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

/** A marker in a body, and where it stands as a JSON pointer ("" for the whole body). */
interface Placed {
  readonly name: string;
  readonly pointer: string;
}

/** One key or index as a JSON pointer writes it (RFC 6901): ~ as ~0, / as ~1. */
const token = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

/** Every marker a body holds, each with the pointer it stands at. */
const placedInputs = (body: Json | undefined): readonly Placed[] => {
  const found: Placed[] = [];
  const walk = (value: Json | undefined, pointer: string): void => {
    const named = markerName(value);
    if (named !== undefined) {
      found.push({ name: named, pointer });
    } else if (isList(value)) {
      for (const [index, item] of value.entries()) {
        walk(item, `${pointer}/${index}`);
      }
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        walk(item, `${pointer}/${token(key)}`);
      }
    }
  };
  walk(body, "");
  return found;
};

/** The names of the inputs a body names, each once. */
export const namedInputs = (body: Json | undefined): readonly string[] => [
  ...new Set(placedInputs(body).map(({ name }) => name)),
];

/**
 * Why a body's markers cannot be filled for a request to `path`, if they cannot: each must name a
 * declared input and stand at one of the pointers that input fills at that path. A marker anywhere
 * else is data a caller passed (free-form fields included), never filled.
 */
export const whyNotPlaced = (
  service: Service,
  path: string,
  body: Json | undefined
): string | undefined => {
  for (const { name, pointer } of placedInputs(body)) {
    const input = (service.api.inputs ?? []).find((each) => each.name === name);
    if (input === undefined) {
      return `it declares no input ${name}`;
    }
    const fill = input.fills.find((each) => each.path === path);
    if (fill === undefined) {
      return `the input ${name} does not go to ${path}`;
    }
    if (!fill.pointers.includes(pointer)) {
      return `the input ${name} goes only at ${fill.pointers.join(", ")} in the body of a request to ${path}, not at ${pointer === "" ? "the whole body" : pointer}`;
    }
  }
  return undefined;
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

/** One input's value, or the refusal: declared, given, still connect's alone. */
const valueOf = Effect.fnUntraced(function* valueOf(
  service: Service,
  record: AccountRecord,
  name: string
) {
  const input = (service.api.inputs ?? []).find((each) => each.name === name);
  if (input === undefined) {
    return yield* refuse(service, `it declares no input ${name}`);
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
 * the service does not declare, a path that is not one of its templates, a marker standing where
 * its input does not fill, one the account has not given, or whose secret another worker may read
 * now.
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
  const misplaced = whyNotPlaced(service, request.path, body);
  if (misplaced !== undefined) {
    return yield* refuse(service, misplaced);
  }
  const values = new Map<string, string>();
  const once: string[] = [];
  for (const name of names) {
    const value = yield* valueOf(service, record, name);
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
 * forgotten. Returns the body to pass on. A successful answer to a capturing path that is not JSON,
 * or whose field is there but not text, is refused: connect cannot keep it and never passes it back.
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
  if (captures.length === 0) {
    return answer.body;
  }
  let body = Option.getOrUndefined(readJson(answer.body));
  if (!(isObject(body) || isList(body))) {
    return yield* refuse(
      service,
      `its answer to ${path} holds a secret connect keeps, and is not JSON: it is withheld`
    );
  }
  for (const capture of captures) {
    const field = capture.field.split(".");
    const value = fieldAt(body, field);
    if (value === undefined) {
      continue;
    }
    if (!isText(value)) {
      return yield* refuse(
        service,
        `its answer to ${path} holds ${capture.field} as something other than text, which connect cannot keep: it is withheld`
      );
    }
    const kept = inputSecret(service.id, record.account, capture.input);
    const before = yield* store
      .read(kept)
      .pipe(
        Effect.catchTag("TokenStoreFailed", () => Effect.succeed(Option.none()))
      );
    const written = yield* store
      .write(kept, Redacted.make(value), before)
      .pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
    // Recorded as given only once it is kept; the answer has it blanked either way.
    if (written) {
      yield* updateAccount(record, (current) => ({
        ...current,
        inputs: [
          ...new Set([
            ...(current.inputs ?? []),
            givenKey(service.id, capture.input),
          ]),
        ],
      }));
    }
    body = withField(body, field, marker(capture.input));
  }
  return body;
});

/**
 * A path template an input or capture may name: under the API's address, with no {+name} (a
 * caller's already-encoded path) and no {name*} (several segments), so the path a request names
 * is exactly one the service declared.
 */
const isOwnPath = (path: string) =>
  path.startsWith("/") && !/\{\+|\*\}/u.test(path);

/** A JSON pointer (RFC 6901) into a body: not the whole body, ~ only as ~0 or ~1. */
const isPointer = (pointer: string) =>
  pointer.startsWith("/") && !/~(?![01])/u.test(pointer);

/** Why one of an input's fills cannot be taken, if it cannot; `seen` holds its paths so far. */
const whyNotFill =
  (name: string, base: string, seen: Set<string>) =>
  ({ path, pointers }: ServiceInput["fills"][number]) => {
    if (!isOwnPath(path)) {
      return `the input ${name}'s path ${path} is not a path under ${base} without {+name} or {name*}`;
    }
    if (seen.has(path)) {
      return `the input ${name} names ${path} twice`;
    }
    seen.add(path);
    if (pointers.length === 0) {
      return `the input ${name} names no place in ${path}'s body it fills`;
    }
    const bad = pointers.find((pointer) => !isPointer(pointer));
    return bad === undefined
      ? undefined
      : `the input ${name}'s pointer ${bad} at ${path} is not a JSON pointer into the body, such as /password`;
  };

/** Why an input's fills cannot be taken, if they cannot: the first fill that cannot. */
const whyNotFills = (input: ServiceInput, base: string) =>
  input.fills.length === 0
    ? `the input ${input.name} names no path it may go to`
    : input.fills
        .map(whyNotFill(input.name, base, new Set()))
        .find((why) => why !== undefined);

/** Why a description's inputs and captures cannot be taken, if they cannot. */
export const whyNotInputs = ({ api, id }: Service): string | undefined => {
  const names = new Set<string>();
  for (const input of api.inputs ?? []) {
    if (names.has(input.name)) {
      return `api.inputs names ${input.name} twice`;
    }
    names.add(input.name);
    if (!fitsEveryAccount(id, input.name)) {
      return `the input ${input.name} would be kept under a secret name longer than the ${MOST_SECRET_NAME} characters iii's console takes for some account names: give it, or the service, a shorter name`;
    }
    const why = whyNotFills(input, api.base_url);
    if (why !== undefined) {
      return why;
    }
    if (input.max_bytes !== undefined && input.kind !== "file") {
      return `the input ${input.name} is text; max_bytes is for a file`;
    }
  }
  const capture = (api.captures ?? []).find(
    (each) =>
      !names.has(each.input) || !isOwnPath(each.path) || each.field === ""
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
 * Moves every input secret of an account to its new name: each is written for connect alone under
 * the new name first, and the old ones go only once every write held. When one does not, it fails
 * with the old ones untouched, and each new name is left as it was before: a copy made is deleted,
 * and what a new name held before is put back. Never in neither place.
 */
export const moveInputs = (record: AccountRecord, to: string) =>
  Effect.gen(function* move() {
    const store = yield* TokenStore;
    const moved: {
      readonly from: string;
      readonly next: string;
      readonly value: Redacted.Redacted;
      /** What the new name held before this move, put back if the move is taken back. */
      readonly before: Option.Option<Redacted.Redacted>;
    }[] = [];
    const copies = Effect.gen(function* copy() {
      for (const given of record.inputs ?? []) {
        const from = keptUnder(record.account, given);
        const value = yield* store.read(from);
        if (Option.isSome(value)) {
          const next = keptUnder(to, given);
          const before = yield* store.read(next);
          const written = yield* store.write(next, value.value, before);
          if (!written) {
            return yield* new TokenStoreFailed({
              operation: "move an input",
              reason: `${next} was written meanwhile`,
            });
          }
          moved.push({ before, from, next, value: value.value });
        }
      }
    });
    // Taken back: only what this move wrote, and what the new name held before it put back.
    const takeBack = Effect.gen(function* takeBack() {
      for (const { before, next, value } of moved) {
        yield* Option.match(before, {
          onNone: () => store.remove(next),
          onSome: (held) =>
            store.write(next, held, Option.some(value)).pipe(Effect.asVoid),
        }).pipe(Effect.ignore);
      }
    });
    yield* copies.pipe(Effect.tapError(() => takeBack));
    for (const { from } of moved) {
      yield* store.remove(from).pipe(Effect.ignore);
    }
  });

/**
 * Takes off every account the inputs recorded as given whose secret is not there (given under a
 * name connect no longer derives, or deleted in the store), so the page says Not given as a
 * request would. Run at start. A secret the store cannot answer for is left recorded.
 */
export const dropStaleInputs = Effect.gen(function* dropStale() {
  const store = yield* TokenStore;
  for (const record of yield* accountsOf()) {
    const stale: string[] = [];
    for (const given of record.inputs ?? []) {
      const readers = yield* store
        .readersOf(keptUnder(record.account, given))
        .pipe(Effect.option);
      if (Option.isSome(readers) && Option.isNone(readers.value)) {
        stale.push(given);
      }
    }
    if (stale.length > 0) {
      yield* updateAccount(record, (current) => ({
        ...current,
        inputs: (current.inputs ?? []).filter((each) => !stale.includes(each)),
      }));
    }
  }
});
