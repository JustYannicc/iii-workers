// One HTTP request to the homeserver or a bridge's provisioning API, on loopback, with a bearer
// token resolved from iii's secrets for that request alone. Plain fetch: with payloads off
// (`iii-effect/private`) nothing copies the address or the token into a trace, and no span of
// Effect's HTTP client records it either. Failures become the messages model's, with the
// homeserver's error code and never a body that could hold a person's words.
import { Effect, Option, Redacted, Schema } from "effect";
import { BackendUnavailable, Refused } from "messages/backend";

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
  constructor(
    status: number | undefined,
    reason: string,
    errcode?: string,
    retryAfterMs?: number
  ) {
    this.errcode = errcode;
    this.retryAfterMs = retryAfterMs;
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
  return new Failed(response.status, reason, code, retryAfterMs);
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
    return new Failed(413, `the answer is more than ${most} bytes`);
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
      `the answer is ${declared} bytes, more than ${most}`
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
        () => new Failed(200, "it answered with something that is not JSON")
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

/** What a request that threw says: a timeout, or nothing answering at the address. */
const thrown = (where: Where, request: Request) => (cause: unknown) =>
  new Failed(
    undefined,
    cause instanceof Error && cause.name === "TimeoutError"
      ? `no answer within ${request.seconds} seconds`
      : `is it running at ${where.base}? (${cause instanceof Error ? cause.name : "no answer"})`
  );

const settled = <A>(where: Where, result: A | Failed) =>
  result instanceof Failed
    ? Effect.fail(settle(where, result))
    : Effect.succeed(result);

/** One request whose answer is JSON, as it came. */
export const askJson = (where: Where, request: Request) =>
  Effect.tryPromise({
    catch: thrown(where, request),
    try: async (signal) => await answerJson(where, request, signal),
  }).pipe(
    Effect.mapError((failure) => settle(where, failure)),
    Effect.flatMap((result) => settled(where, result))
  );

/** One request whose answer is a file, refused past `most` bytes. */
export const bytes = (where: Where, request: Request, most: number) =>
  Effect.tryPromise({
    catch: thrown(where, request),
    try: async (signal) => await answerBytes(where, request, signal, most),
  }).pipe(
    Effect.mapError((failure) => settle(where, failure)),
    Effect.flatMap((result) => settled(where, result))
  );

/** A path part, encoded: room and event ids hold `!`, `$`, `:` and more. */
export const part = (value: string) => encodeURIComponent(value);
