// A person's secrets a service's requests may carry (inputs), and those an answer hands back
// (captures). A service declares each input, the paths it may go to and the exact places in each
// body it fills (JSON pointers); the person gives it on the Connections page, and connect keeps it for
// itself alone under a name it derives. A request names an input, {"$input": name}, never a
// secret, and connect fills it in just before sending, only where the input says it goes: a marker
// anywhere else, such as inside free-form data a caller passed, is refused unsent. A request refused
// because an input is not given is kept on the account (inputs_asked), so the page asks for it then.
import { Effect, Option, Redacted, Schema } from "effect";
import { raise } from "iii-effect";

import {
  accountsOf,
  modifyAccount,
  now,
  sameAccount,
  updateAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { DEFAULT_INPUT_BYTES, inputChanged } from "./contracts.ts";
import type { Service, ServiceInput } from "./contracts.ts";
import { requestRefused } from "./failures.ts";
import {
  fitsEveryAccount,
  inputSecret,
  MOST_SECRET_NAME,
} from "./input-names.ts";
import {
  aheadOf,
  namedBy,
  secretOf,
  valueFor,
  withoutAhead,
} from "./inputs-ahead.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { TokenStore } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

export { inputSecret } from "./input-names.ts";

/** How an account records a given input: the service it belongs to and its name, service:name. */
export const givenKey = (service: string, input: string) =>
  `${service}:${input}`;

/** The secret a recorded input is kept under, from its record. */
export const keptUnder = (account: string, given: string, isForOne = false) => {
  const at = given.indexOf(":");
  return secretOf(given.slice(0, at), account, given.slice(at + 1), isForOne);
};

/** Tells an open Connections page that an input was asked for, given or let go. Never fails. */
export const tellInput = (
  record: Pick<AccountRecord, "account">,
  service: string,
  input: string,
  status: (typeof inputChanged.input.Type)["status"]
) =>
  raise(inputChanged, {
    account: record.account,
    input,
    service,
    status,
  }).pipe(
    Effect.catchTag("CallFailed", () =>
      Effect.logWarning("nobody was told that an input changed")
    ),
    Effect.asVoid
  );

/** The account no longer asked for an input. */
export const withoutAsked = (
  { inputs_asked: asked = [], ...current }: AccountRecord,
  input: string
): AccountRecord => {
  const left = asked.filter((each) => each.input !== input);
  return left.length === 0 ? current : { ...current, inputs_asked: left };
};

/** The account with an input given, and so no longer asked for. */
export const withInput = (
  current: AccountRecord,
  given: string
): AccountRecord => ({
  ...withoutAhead(withoutAsked(current, given), [given]),
  inputs: [...new Set([...(current.inputs ?? []), given])],
});

/** Whether an account is asked for an input already, for a request to this path. */
const isAsked = (
  asked: AccountRecord["inputs_asked"],
  input: string,
  path: string
) => (asked ?? []).some((each) => each.input === input && each.path === path);

/**
 * Keeps on the account what a refused request wanted of the person, by its declared path, and tells
 * an open page. A request refused again for the same thing changes nothing.
 */
const askFor = Effect.fnUntraced(function* askFor(
  service: Service,
  record: AccountRecord,
  names: readonly string[],
  path: string
) {
  const written = yield* modifyAccount(record, (current) => {
    // Another account made under the name since was asked for nothing.
    if (!sameAccount(current, record)) {
      return Option.none();
    }
    const asked = current.inputs_asked ?? [];
    // One the person gave after this request read the account is there now: not asked for.
    const wanted = names.flatMap((name) => {
      const input = givenKey(service.id, name);
      const givenSince =
        (current.inputs ?? []).includes(input) &&
        !(record.inputs ?? []).includes(input);
      return givenSince || isAsked(asked, input, path) ? [] : [{ input, path }];
    });
    return wanted.length === 0
      ? Option.none()
      : Option.some({
          ...current,
          inputs_asked: [
            ...asked.filter(
              (each) => !wanted.some(({ input }) => input === each.input)
            ),
            ...wanted,
          ],
        });
  });
  if (Option.isNone(written)) {
    return;
  }
  const { after, before } = written.value;
  for (const name of names) {
    const input = givenKey(service.id, name);
    if (
      isAsked(after.inputs_asked, input, path) &&
      !isAsked(before.inputs_asked, input, path)
    ) {
      yield* tellInput(record, service.id, name, "asked");
    }
  }
});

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
    const placed = markerName(value);
    if (placed !== undefined) {
      found.push({ name: placed, pointer });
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

/** The markers a body holds, each once: an input's name, with whom it is for when it says so. */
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
): Said | undefined => {
  for (const { name: marked, pointer } of placedInputs(body)) {
    const { name, whom } = namedBy(marked);
    const input = (service.api.inputs ?? []).find((each) => each.name === name);
    // A marker's name is the caller's until it matches a declared input, so it is never said.
    if (input === undefined) {
      return say("inputs.marker-undeclared");
    }
    if ((input.for_whom === true) !== (whom !== undefined)) {
      return say(
        whom === undefined ? "inputs.for-whom-unsaid" : "inputs.for-nobody"
      );
    }
    const fill = input.fills.find((each) => each.path === path);
    if (fill === undefined) {
      return say("inputs.not-that-path");
    }
    if (!fill.pointers.includes(pointer)) {
      // Where the marker stands is the caller's, so it is never said; nor are the description's
      // pointers and path, which are no name connect may repeat.
      return say("inputs.not-where-it-stands");
    }
  }
  return undefined;
};

/** The body with every marker of `values` replaced by its value. */
const filledIn = (body: Json, values: ReadonlyMap<string, string>): Json => {
  const placed = markerName(body);
  if (placed !== undefined) {
    return values.get(placed) ?? body;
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
export const whyNotFile = (
  input: ServiceInput,
  base64: string
): Said | undefined => {
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) {
    return say("inputs.not-base64");
  }
  const bytes = Buffer.from(base64, "base64").byteLength;
  const most = input.max_bytes ?? DEFAULT_INPUT_BYTES;
  return bytes > most
    ? say("inputs.too-large", { count: bytes, count2: most })
    : undefined;
};

/** An input that goes with one request, and what that carries. */
export interface SentOnce {
  readonly name: string;
  /** What its secret holds: the value, or with whom it is for (inputs-ahead.ts). */
  readonly sent: string;
  readonly whom?: string | undefined;
}

/** What a request carries once its inputs are filled in, and what to do after it is answered. */
export interface Filled<R> {
  readonly request: R;
  /** The values filled in, to blank in the answer. */
  readonly secrets: readonly Redacted.Redacted[];
  /** Inputs that go with one request, each with the value it carries: `takeOnce` as it leaves. */
  readonly once: readonly SentOnce[];
}

const refuse = (service: Service, reason: Said) =>
  requestRefused(say("inputs.refused", { reason, service: nameOf(service) }));

/** An input's value, or why the person has to give it. */
type Held =
  | {
      readonly _tag: "held";
      readonly once: SentOnce | undefined;
      readonly text: string;
    }
  | { readonly _tag: "missing"; readonly name: string; readonly why: Said };

/** One input's value, or why it is missing: not given, or no longer connect's alone. */
const valueOf = Effect.fnUntraced(function* valueOf(
  service: Service,
  record: AccountRecord,
  marked: string
) {
  const { name, whom } = namedBy(marked);
  const input = (service.api.inputs ?? []).find((each) => each.name === name);
  if (input === undefined) {
    return yield* refuse(service, say("inputs.no-such-input"));
  }
  const missing = (why: Said): Held => ({ _tag: "missing", name, why });
  const key = givenKey(service.id, name);
  if (whom === undefined) {
    if (!(record.inputs ?? []).includes(key)) {
      return missing(say("inputs.not-given"));
    }
  } else {
    // Never asked for here: the request has the id alone, and the person needs a name.
    const ahead = aheadOf(record, key, yield* now);
    if (ahead?.given !== true) {
      return yield* refuse(service, say("inputs.not-given-for"));
    }
    if (ahead.for?.id !== whom) {
      return yield* refuse(service, say("inputs.given-for-another"));
    }
  }
  const kept = secretOf(service.id, record.account, name, whom !== undefined);
  // A store that cannot say is no reason to ask the person for what they gave.
  const store = yield* TokenStore;
  const { sole, value } = yield* Effect.gen(function* look() {
    if (Option.isNone(yield* store.readersOf(kept))) {
      return { sole: true, value: Option.none<Redacted.Redacted>() };
    }
    // Read only while it is connect's alone.
    return (yield* store.soleReader(kept))
      ? { sole: true, value: yield* store.read(kept) }
      : { sole: false, value: Option.none<Redacted.Redacted>() };
  }).pipe(
    Effect.catchTag("TokenStoreFailed", () =>
      refuse(service, say("inputs.store-silent"))
    )
  );
  const sent = value.pipe(Option.map(Redacted.value));
  const text = Option.getOrUndefined(
    whom === undefined
      ? sent
      : sent.pipe(Option.flatMap((held) => valueFor(whom, held)))
  );
  if (whom !== undefined && (!sole || text === undefined)) {
    return yield* refuse(service, say("inputs.not-given-for"));
  }
  if (!sole) {
    return missing(say("inputs.no-longer-alone"));
  }
  if (Option.isNone(sent) || text === undefined) {
    return missing(say("inputs.not-given"));
  }
  const badFile = input.kind === "file" ? whyNotFile(input, text) : undefined;
  if (badFile !== undefined) {
    return yield* refuse(service, badFile);
  }
  const held: Held = {
    _tag: "held",
    once: input.once === true ? { name, sent: sent.value, whom } : undefined,
    text,
  };
  return held;
});

/**
 * Fills the inputs a request's body names, or refuses before anything is read or sent: an input
 * the service does not declare, a path that is not one of its templates, a marker standing where
 * its input does not fill, one the account has not given, or whose secret another worker may read
 * now. The last two are kept on the account, all of the request's at once, for the page to ask for.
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
    return yield* refuse(service, say("inputs.json-only"));
  }
  if (names.length === 0 || body === undefined) {
    return { once: [], request, secrets: [] } satisfies Filled<R>;
  }
  if (request.url !== undefined) {
    return yield* refuse(service, say("inputs.api-only"));
  }
  const misplaced = whyNotPlaced(service, request.path, body);
  if (misplaced !== undefined) {
    return yield* refuse(service, misplaced);
  }
  const values = new Map<string, string>();
  const once: SentOnce[] = [];
  const missing: Extract<Held, { readonly _tag: "missing" }>[] = [];
  for (const name of names) {
    const value = yield* valueOf(service, record, name);
    if (value._tag === "missing") {
      missing.push(value);
      continue;
    }
    values.set(name, value.text);
    if (value.once !== undefined) {
      once.push(value.once);
    }
  }
  const [first] = missing;
  if (first !== undefined) {
    yield* askFor(
      service,
      record,
      missing.map(({ name }) => name),
      request.path
    );
    return yield* refuse(service, first.why);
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

/** Whether the store still holds the very value a request is about to carry. */
const isAsRead = Effect.fnUntraced(function* isAsRead(
  service: Service,
  account: AccountRecord,
  { name, sent, whom }: SentOnce
) {
  const held = yield* (yield* TokenStore)
    .read(secretOf(service.id, account.account, name, whom !== undefined))
    .pipe(
      Effect.catchTag("TokenStoreFailed", () =>
        refuse(service, say("inputs.store-silent"))
      )
    );
  return Option.exists(held, (value) => Redacted.value(value) === sent);
});

/** Takes inputs off an account, all in one write or none: whether they were there and it was made. */
const takenOff = Effect.fnUntraced(function* takenOff(
  service: Service,
  account: AccountRecord,
  once: readonly SentOnce[]
) {
  const at = yield* now;
  const keys = once.map(({ name }) => givenKey(service.id, name));
  const written = yield* modifyAccount(account, (current) => {
    const inputs = current.inputs ?? [];
    const isThere = ({ name, whom }: SentOnce) => {
      const key = givenKey(service.id, name);
      if (whom === undefined) {
        return inputs.includes(key);
      }
      const ahead = aheadOf(current, key, at);
      return ahead?.given === true && ahead.for?.id === whom;
    };
    return sameAccount(current, account) && once.every(isThere)
      ? Option.some({
          ...withoutAhead(current, keys),
          inputs: inputs.filter((each) => !keys.includes(each)),
        })
      : Option.none();
  });
  return Option.isSome(written);
});

/**
 * Forgets the `once` inputs a request carries, right before it is sent: each goes with one request,
 * whatever comes of it (an answer, none, or a caller that stopped waiting). They come off the account
 * first, in one write that only one request can make, another connect's included; without it nothing
 * is sent. So of two requests that carry the same one the second is refused unsent, and so is one
 * whose input the person deleted or gave again since it was read, or whose account is gone. The lock
 * is for the store: a value the person gives meanwhile is written after the old one is deleted.
 */
export const takeOnce = Effect.fnUntraced(function* takeOnce(
  service: Service,
  record: AccountRecord,
  once: readonly SentOnce[]
) {
  if (once.length === 0) {
    return;
  }
  yield* changingLinks(
    Effect.gen(function* take() {
      const account = (yield* accountsOf(record.service)).find((stored) =>
        sameAccount(stored, record)
      );
      const isMine =
        account !== undefined &&
        !(yield* Effect.all(
          once.map((input) => isAsRead(service, account, input))
        )).includes(false) &&
        (yield* takenOff(service, account, once));
      if (!isMine) {
        return yield* refuse(service, say("inputs.not-as-read"));
      }
      const store = yield* TokenStore;
      for (const { name, whom } of once) {
        yield* store
          .remove(
            secretOf(service.id, account.account, name, whom !== undefined)
          )
          .pipe(
            Effect.catchTag("TokenStoreFailed", () =>
              Effect.logWarning(
                `an input used once could not be deleted and stays in the secret store: ${service.id}, ${account.account}, ${name}`
              )
            )
          );
        yield* tellInput(account, service.id, name, "not_given");
      }
      // Off the account, nothing would delete it later: a caller that stops waiting stops after.
    }).pipe(Effect.uninterruptible),
    service
  );
});

/** Keeps a secret an answer brought as the account's input, connect its only reader. */
const keepCaptured = Effect.fnUntraced(function* keepCaptured(
  service: Service,
  account: AccountRecord,
  name: string,
  value: string
) {
  const store = yield* TokenStore;
  const kept = inputSecret(service.id, account.account, name);
  const before = yield* store
    .read(kept)
    .pipe(
      Effect.catchTag("TokenStoreFailed", () => Effect.succeed(Option.none()))
    );
  const written = yield* store
    .write(kept, Redacted.make(value), before)
    .pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
  // Recorded as given only once it is kept.
  if (written) {
    yield* updateAccount(account, (current) =>
      withInput(current, givenKey(service.id, name))
    );
    yield* tellInput(account, service.id, name, "given");
  }
});

/**
 * After an answer: a declared capture's field is kept as the account's input, connect its only
 * reader, and replaced by the marker. Returns the body to pass on. A successful answer to a capturing
 * path that is not JSON, or whose field is there but not text, is refused: connect cannot keep it and
 * never passes it back.
 * The account may have been removed while the request was out: it is found again by its id, and is
 * not removed meanwhile (changingLinks).
 */
export const afterAnswer = Effect.fnUntraced(function* afterAnswer(
  service: Service,
  record: AccountRecord,
  path: string,
  answer: { readonly status: number; readonly body: unknown }
) {
  const captures = (service.api.captures ?? []).filter(
    (capture) => capture.path === path
  );
  if (!succeeded(answer.status) || captures.length === 0) {
    return answer.body;
  }
  return yield* changingLinks(
    Effect.gen(function* settle() {
      const account = (yield* accountsOf(record.service)).find((stored) =>
        sameAccount(stored, record)
      );
      let body = Option.getOrUndefined(readJson(answer.body));
      if (!(isObject(body) || isList(body))) {
        return yield* refuse(service, say("inputs.capture-not-json"));
      }
      for (const capture of captures) {
        const field = capture.field.split(".");
        const value = fieldAt(body, field);
        if (value === undefined) {
          continue;
        }
        if (!isText(value)) {
          return yield* refuse(service, say("inputs.capture-not-text"));
        }
        // The answer has it blanked whether or not it is kept.
        if (account !== undefined) {
          yield* keepCaptured(service, account, capture.input, value);
        }
        body = withField(body, field, marker(capture.input));
      }
      return body;
    }),
    service
  );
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
  (seen: Set<string>) =>
  ({ path, pointers }: ServiceInput["fills"][number]): Said | undefined => {
    if (!isOwnPath(path)) {
      return say("inputs.fill-not-own-path");
    }
    if (seen.has(path)) {
      return say("inputs.fill-twice");
    }
    seen.add(path);
    if (pointers.length === 0) {
      return say("inputs.fill-no-place");
    }
    const bad = pointers.find((pointer) => !isPointer(pointer));
    return bad === undefined ? undefined : say("inputs.fill-bad-pointer");
  };

/** Why an input's fills cannot be taken, if they cannot: the first fill that cannot. */
const whyNotFills = (input: ServiceInput): Said | undefined =>
  input.fills.length === 0
    ? say("inputs.no-path")
    : input.fills.map(whyNotFill(new Set())).find((why) => why !== undefined);

/** Why a description's inputs and captures cannot be taken, if they cannot. */
export const whyNotInputs = ({ api, id }: Service): Said | undefined => {
  const names = new Set<string>();
  for (const input of api.inputs ?? []) {
    if (names.has(input.name)) {
      return say("inputs.named-twice");
    }
    names.add(input.name);
    if (!fitsEveryAccount(id, input.name, input.for_whom)) {
      return say("inputs.name-too-long", { count: MOST_SECRET_NAME });
    }
    const why = whyNotFills(input);
    if (why !== undefined) {
      return why;
    }
    if (input.max_bytes !== undefined && input.kind !== "file") {
      return say("inputs.max-bytes-text");
    }
    if (
      input.for_whom === true &&
      (input.once !== true || input.needed === "always")
    ) {
      return say("inputs.for-whom-once");
    }
  }
  const capture = (api.captures ?? []).find(
    (each) =>
      !names.has(each.input) ||
      !isOwnPath(each.path) ||
      each.field === "" ||
      // An answer does not say whom a secret in it is for.
      api.inputs?.find(({ name }) => name === each.input)?.for_whom === true
  );
  return capture === undefined ? undefined : say("inputs.bad-capture");
};

/** Deletes every input secret of an account: it is being removed. Never fails. */
export const forgetInputs = (record: AccountRecord) =>
  Effect.gen(function* forget() {
    const store = yield* TokenStore;
    for (const given of record.inputs ?? []) {
      yield* store.remove(keptUnder(record.account, given)).pipe(Effect.ignore);
    }
    for (const { for: whom, given, input } of record.inputs_ahead ?? []) {
      if (given === true && whom !== undefined) {
        yield* store
          .remove(keptUnder(record.account, input, true))
          .pipe(Effect.ignore);
      }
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
