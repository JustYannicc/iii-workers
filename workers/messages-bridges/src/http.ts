// One HTTP request to the homeserver or a bridge's provisioning API, on loopback, with a bearer
// token resolved from iii's secrets for that request alone. Plain fetch: with payloads off
// (`iii-effect/private`) nothing copies the address or the token into a trace, and no span of
// Effect's HTTP client records it either. Failures become the messages model's, with the
// homeserver's error code and never a body that could hold a person's words.
import { Effect, Option, Redacted, Schema } from "effect";
import { BackendUnavailable, OutcomeUnknown, Refused } from "messages/backend";

export const BACKEND = "bridges";

/** The most of an answer read as JSON; a sync of every chat stays well below it. */
const MOST_JSON_BYTES = 32 * 1024 * 1024;
/** The longest error text passed on from the homeserver or a bridge. */

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

export interface Request {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  /** Under the address, starting with `/`; each value in it already encoded. */
  readonly path: string;
  readonly query?: Query;
  readonly json?: Schema.Json;
  readonly bytes?: { readonly data: Uint8Array; readonly type: string };
  /** How long to wait for the whole answer. */
  readonly seconds: number;
}

export interface Where {
  /** The homeserver's or a bridge's address, loopback http. */
  readonly base: string;
  /** What it is, in the words a failure uses: "the homeserver", "the whatsapp bridge". */
  readonly what: string;
  readonly token: Redacted.Redacted;
}

/** An answer read as bytes, with its type as the server named it. */
export interface Bytes {
  readonly data: Uint8Array;
  readonly type: string | undefined;
}

/** A request that did not answer what was asked, with its status where it had one. */
class Failed {
  readonly status: number | undefined;
  readonly reason: string;
  readonly errcode: string | undefined;
  /** How long a server that limits requests asks to be left alone. */
  readonly retryAfterMs: number | undefined;
  /** Whether what was asked may have been done all the same. */
  readonly mayBeDone: boolean;
  constructor(
    status: number | undefined,
    reason: string,
    more: {
      readonly errcode?: string | undefined;
      readonly mayBeDone: boolean;
      readonly retryAfterMs?: number | undefined;
    }
  ) {
    this.errcode = more.errcode;
    this.mayBeDone = more.mayBeDone;
    this.retryAfterMs = more.retryAfterMs;
    this.status = status;
    this.reason = reason;
  }
}

const urlOf = (base: string, request: Request) => {
  const url = new URL(`${base}${request.path}`);
  for (const [name, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(name, String(value));
    }
  }
  return url;
};

const AnyJson = Schema.fromJsonString(Schema.Json);

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    errcode: Schema.optionalKey(Schema.String),
    retry_after_ms: Schema.optionalKey(Schema.Finite),
  })
);

/** A Matrix or mautrix error code, such as M_FORBIDDEN or FI.MAU.BRIDGE_NOT_LOGGED_IN. */
const ERRCODE = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/u;

/**
 * What a failure is, in this worker's words: the status, and the server's errcode when it gave one
 * of the right form. Never the server's error text: it can name a room, a contact or a login, and a
 * failure's fields reach the engine's traces.
 */
const refusalOf = async (response: Response) => {
  const body = Schema.decodeUnknownOption(ErrorBody)(await response.text());
  const code = body.pipe(
    Option.flatMap(({ errcode }) =>
      errcode === undefined ? Option.none() : Option.some(errcode)
    ),
    Option.filter((each) => ERRCODE.test(each)),
    Option.getOrUndefined
  );
  const reason =
    code === undefined
      ? `it answered ${response.status}`
      : `it answered ${response.status} (${code})`;
  // Seconds in the header; the body's milliseconds are the older form.
  const header = Number(response.headers.get("retry-after") ?? "NaN");
  const retryAfterMs = Number.isFinite(header)
    ? header * 1000
    : Option.getOrUndefined(body)?.retry_after_ms;
  return new Failed(response.status, reason, {
    errcode: code,
    // A server that broke down over a request may have done it first; a refusal did not.
    mayBeDone: response.status >= 500,
    retryAfterMs,
  });
};

/** Reads the rest of a body; past `most` bytes it stops, refused. */
const drain = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  most: number,
  chunks: Uint8Array[],
  size: number
): Promise<Buffer | Failed> => {
  const next = await reader.read();
  if (next.done) {
    return Buffer.concat(chunks);
  }
  const total = size + next.value.byteLength;
  if (total > most) {
    await reader.cancel();
    return new Failed(413, `the answer is more than ${most} bytes`, {
      mayBeDone: true,
    });
  }
  chunks.push(next.value);
  return await drain(reader, most, chunks, total);
};

/** Reads a body up to `most` bytes; a larger one is refused once it is past the limit. */
const readUpTo = async (response: Response, most: number) => {
  const declared = Number(response.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > most) {
    await response.body?.cancel();
    return new Failed(
      413,
      `the answer is ${declared} bytes, more than ${most}`,
      { mayBeDone: true }
    );
  }
  return response.body === null
    ? Buffer.alloc(0)
    : await drain(response.body.getReader(), most, [], 0);
};

/** Sends the request with the token; a refusal is `Failed` with the server's own words. */
const exchange = async (
  where: Where,
  request: Request,
  signal: AbortSignal
) => {
  const headers = new Headers({
    authorization: `Bearer ${Redacted.value(where.token)}`,
  });
  const init: RequestInit = {
    headers,
    method: request.method,
    redirect: "error",
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(request.seconds * 1000),
    ]),
  };
  if (request.json !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(request.json);
  } else if (request.bytes !== undefined) {
    headers.set("content-type", request.bytes.type);
    init.body = request.bytes.data;
  }
  const response = await fetch(urlOf(where.base, request), init);
  return response.ok ? response : await refusalOf(response);
};

const answerJson = async (
  where: Where,
  request: Request,
  signal: AbortSignal
) => {
  const response = await exchange(where, request, signal);
  if (response instanceof Failed) {
    return response;
  }
  const read = await readUpTo(response, MOST_JSON_BYTES);
  if (read instanceof Failed) {
    return read;
  }
  const text = read.toString("utf-8");
  return text === ""
    ? {}
    : Option.getOrElse(
        Schema.decodeUnknownOption(AnyJson)(text),
        () =>
          new Failed(200, "it answered with something that is not JSON", {
            mayBeDone: true,
          })
      );
};

const answerBytes = async (
  where: Where,
  request: Request,
  signal: AbortSignal,
  most: number
): Promise<Bytes | Failed> => {
  const response = await exchange(where, request, signal);
  if (response instanceof Failed) {
    return response;
  }
  const read = await readUpTo(response, most);
  return read instanceof Failed
    ? read
    : {
        data: new Uint8Array(read),
        type: response.headers.get("content-type") ?? undefined,
      };
};

/** A failure in the model's words: unreachable or overloaded is unavailable, a refusal is refused. */
const settle = (where: Where, failure: Failed) => {
  const { status, reason } = failure;
  if (status === undefined || status === 429 || status >= 500) {
    // The status and code stay for local callers, as below: X's hold on sign-ins is a 429.
    return Object.assign(
      new BackendUnavailable({
        backend: BACKEND,
        reason: `${where.what} did not answer: ${reason}`,
      }),
      {
        errcode: failure.errcode,
        retryAfterMs: failure.retryAfterMs,
        status,
      }
    );
  }
  // Keep the validated code for local callers. The public failure schema stays unchanged.
  return Object.assign(
    new Refused({
      backend: BACKEND,
      reason: `${where.what} refused: ${reason}`,
      status,
    }),
    { errcode: failure.errcode }
  );
};

/**
 * Whether a request that threw never left, since no connection was made: fetch puts what the
 * connection failed with in its `cause`.
 */
const neverLeft = Schema.is(
  Schema.Struct({
    cause: Schema.Struct({
      code: Schema.Literals([
        "EADDRNOTAVAIL",
        "ECONNREFUSED",
        "UND_ERR_CONNECT_TIMEOUT",
      ]),
    }),
  })
);

/** What a request that threw says: nothing at the address, no answer in time, or one cut off. */
const thrown = (where: Where, request: Request) => (cause: unknown) => {
  const name = cause instanceof Error ? cause.name : "no answer";
  if (neverLeft(cause)) {
    return new Failed(undefined, `is it running at ${where.base}? (${name})`, {
      mayBeDone: false,
    });
  }
  return new Failed(
    undefined,
    name === "TimeoutError"
      ? `no answer within ${request.seconds} seconds`
      : `the connection was lost (${name})`,
    { mayBeDone: true }
  );
};

const failing = <A>(result: A | Failed) =>
  result instanceof Failed ? Effect.fail(result) : Effect.succeed(result);

const exchangeJson = (where: Where, request: Request) =>
  Effect.tryPromise({
    catch: thrown(where, request),
    try: async (signal) => await answerJson(where, request, signal),
  }).pipe(Effect.flatMap(failing));

/** One request whose answer is JSON, as it came. */
export const askJson = (where: Where, request: Request) =>
  exchangeJson(where, request).pipe(
    Effect.mapError((failure) => settle(where, failure))
  );

/**
 * One request that does something others see. When it may have been done though no answer says so,
 * it fails with `OutcomeUnknown`, never as refused or unavailable: that would have it done twice.
 */
export const actJson = (where: Where, request: Request) =>
  exchangeJson(where, request).pipe(
    Effect.mapError((failure) =>
      failure.mayBeDone
        ? new OutcomeUnknown({
            backend: BACKEND,
            reason: `asked ${where.what}, ${failure.reason}`,
          })
        : settle(where, failure)
    )
  );

/** One request whose answer is a file, refused past `most` bytes. */
export const bytes = (where: Where, request: Request, most: number) =>
  Effect.tryPromise({
    catch: thrown(where, request),
    try: async (signal) => await answerBytes(where, request, signal, most),
  }).pipe(
    Effect.flatMap(failing),
    Effect.mapError((failure) => settle(where, failure))
  );

/** A path part, encoded: room and event ids hold `!`, `$`, `:` and more. */
export const part = (value: string) => encodeURIComponent(value);
