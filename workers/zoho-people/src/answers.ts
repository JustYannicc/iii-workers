import { ServiceRefused, UnexpectedAnswer } from "connect/service";
// Reading Zoho People's answers. Two things make them unlike most APIs:
//
// - Ids are 18-digit numbers, and some answers write them as JSON numbers (a leave's id, an
//   employee's Zoho_ID). JavaScript keeps 15 to 16 digits of a number, so connect's JSON.parse
//   would hand on a different id. Requests here therefore take the answer's bytes and read them
//   with every long number kept as text.
// - Its older API answers a failure with HTTP 200 and says so inside: { response: { status: 1,
//   errors } }. Its newer one answers { status: "failure", errors }.
import { Effect, Option, Predicate, Schema } from "effect";

export const NAME = "Zoho People";

// A number of 16 or more digits outside a string: ids, never amounts.
const LONG_NUMBER =
  /(?<quoted>"(?:[^"\\]|\\.)*")|(?<![\d.eE+-])(?<long>-?\d{16,})(?=\s*[,}\]])/gu;

/** JSON with every number of 16 or more digits read as a string, so no id loses its digits. */
export const parseExact = (text: string): unknown =>
  JSON.parse(
    text.replaceAll(LONG_NUMBER, (match, quoted: string | undefined) =>
      quoted === undefined ? `"${match}"` : match
    )
  ) as unknown;

/** A field of an answer that may not be an object. */
export const at = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;

/**
 * Zoho's error codes a refusal keeps as its `code`, those a function branches on: permission
 * denied (7037 to 7040 in its older API, 9000 in its time tracker). Any other is `other`; Zoho's
 * words are never passed on, since they may echo what the request carried.
 */
export const PERMISSION_CODES: ReadonlySet<string> = new Set([
  "7037",
  "7038",
  "7039",
  "7040",
  "9000",
]);

/** A code given as text or a number. */
const asCode = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Finite])
);

/** A code given as a number. */
const asNumber = Schema.decodeUnknownOption(Schema.Finite);

// Zoho's error code, from either API's shape, when it is one the worker knows.
export const codeOf = (body: unknown): string => {
  const inner = at(body, "response") ?? body;
  // v1 { response: { errors } } (an object or a list), v2 { error }, v3 { code, message }.
  const errors: unknown =
    at(inner, "errors") ?? at(body, "errors") ?? at(body, "error");
  const list: readonly unknown[] = Array.isArray(errors) ? errors : [errors];
  const [first] = list;
  // Exactly where the worker read a code before: an error's own code, as a number or text, or a
  // code at the top only when it is a number. Wider would let a punch fall back to the web app on
  // answers that used to refuse.
  const candidates = [
    Option.getOrElse(Option.map(asCode(at(first, "code")), String), () => ""),
    Option.getOrElse(Option.map(asNumber(at(body, "code")), String), () => ""),
  ];
  return candidates.find((code) => PERMISSION_CODES.has(code)) ?? "other";
};

/** Whether an answer says, inside, that the request failed. */
const failed = (body: unknown): boolean => {
  const inner = at(body, "response");
  // The work-from-home API answers { status: 1, code: 8054, message } with no "response" around it.
  const code = at(body, "code");
  return (
    at(inner, "status") === 1 ||
    (at(body, "status") === 1 && typeof code === "number" && code !== 0) ||
    at(body, "status") === "failure" ||
    at(body, "status") === "error"
  );
};

/** A refusal Zoho wrote inside a 200, of all of a request or, where it says so, of a part of it. */
export const refusedInside = (code: string) =>
  new ServiceRefused({
    code,
    reason: "said inside its answer that the request failed",
    service: NAME,
    status: 200,
  });

/** Read an answer's bytes as Zoho People JSON, failing as ServiceRefused when it says it failed. */
export const readAnswer = (download: {
  readonly base64: string;
}): Effect.Effect<unknown, ServiceRefused | UnexpectedAnswer> => {
  const text = Buffer.from(download.base64, "base64").toString("utf-8");
  let body: unknown;
  try {
    body = parseExact(text);
  } catch {
    return Effect.fail(
      new UnexpectedAnswer({
        reason: "the answer was not JSON",
        service: NAME,
      })
    );
  }
  return failed(body)
    ? Effect.fail(refusedInside(codeOf(body)))
    : Effect.succeed(body);
};

/** A text field, or undefined for Zoho's "-" and "" for nothing. */
export const string = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "-" && value !== ""
    ? value
    : undefined;

/** Only the fields that have a value, so an output never carries an undefined. */
export const given = <A extends object>(fields: A) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same keys, undefined ones dropped
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as { [K in keyof A as undefined extends A[K] ? never : K]: A[K] } & {
    [K in keyof A as undefined extends A[K] ? K : never]?: Exclude<
      A[K],
      undefined
    >;
  };

/** One row of a list, its fields not yet read. */
export const Row = Schema.Record(Schema.String, Schema.Unknown);

/** The newer API's lists: { data: [...], is_next_available }. */
export const Listed = Schema.Struct({
  data: Schema.optionalKey(Schema.Array(Row)),
  is_next_available: Schema.optionalKey(Schema.Boolean),
});

/** A Zoho record id, as digits whether it came as text or as a number; undefined otherwise. */
export const idOf = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : string(value);
  return text !== undefined && /^\d{1,30}$/u.test(text) ? text : undefined;
};

/** A number Zoho wrote as a number or as text; undefined for anything else. Its -0 is 0. */
export const numberOf = (value: unknown): number | undefined => {
  const written = typeof value === "number" ? value : string(value)?.trim();
  if (written === undefined || written === "") {
    return undefined;
  }
  const parsed = Number(written);
  return Number.isFinite(parsed) ? parsed + 0 : undefined;
};

/** Zoho answered without something this worker needs. */
export const unexpected = (reason: string) =>
  new UnexpectedAnswer({ reason, service: NAME });

/** Omit the count on a complete page. Pagination always counts Zoho's original rows. */
export const leftOut = (count: number) =>
  count === 0 ? {} : { left_out: count };
