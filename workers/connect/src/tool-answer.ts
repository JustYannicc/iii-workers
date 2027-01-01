import * as Sse from "effect/encoding/Sse";
// What an MCP server's answer to one tools/call means: the tool's answer, who refused it, or that
// nothing clear came back. Read from its status, its JSON-RPC message and what the service's
// description says of its refusals (api.tools.errors): never from words, but for the whole sentences
// a description lists. Every judgement says whether anything can have been done, and where the
// answer does not settle it, it says that it may have.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { readAnswerJson } from "./answer-json.ts";
import type { Service } from "./contracts.ts";
import { codeIn } from "./error-code.ts";
import { at, isNumber, isText } from "./json-pointer.ts";
import type { Json } from "./json-pointer.ts";
import type { ServiceTools } from "./service-tools.ts";
import type { RefusedBy } from "./tool-failures.ts";

/** Every call is one POST of its own, so one id serves them all. */
export const CALL_ID = 1;

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
type JsonObject = Readonly<Record<string, Json>>;

/** What a call came to. */
export type ToolOutcome =
  | {
      readonly _tag: "answered";
      readonly content: readonly Json[];
      readonly structured?: Json;
    }
  /** The sign-in was refused before anything was done. */
  | { readonly _tag: "unauthorized" }
  | {
      readonly _tag: "refused";
      readonly by: RefusedBy;
      readonly mayHaveRun: boolean;
    }
  | {
      readonly _tag: "failed";
      readonly code: string;
      readonly mayHaveRun: boolean;
      /** The server may not know the tool any more: its own list says. */
      readonly maybeGone: boolean;
      /**
       * The address or the method was not found, so nobody there read the call: it says nothing of
       * what the tool was asked about, as a tool's own "not found" does.
       */
      readonly nowhere: boolean;
      readonly status: number;
    }
  | { readonly _tag: "redirected"; readonly status: number }
  /** The service asks the person first, and has done nothing. */
  | { readonly _tag: "asks"; readonly result: Json }
  /** No clear answer: it may have been done. */
  | { readonly _tag: "unclear" };

const UNCLEAR: ToolOutcome = { _tag: "unclear" };

/** An answer's bytes as JSON, or nothing when they are not, or cannot be trusted. */
const jsonOf = (text: string): Json | undefined => {
  const read = readAnswerJson(text);
  return "json" in read ? read.json : undefined;
};

/** Whether a message is the answer to our call: a result or an error, not a note on the way. */
const answersUs = (message: Json | undefined): message is JsonObject =>
  isObject(message) &&
  ((message.id === CALL_ID && message.result !== undefined) ||
    (message.error !== undefined &&
      // An error about a request the server could not read names none.
      (message.id === CALL_ID ||
        message.id === undefined ||
        message.id === null)));

/**
 * Feeds an event stream piece by piece and says when the answer to our call is in: a server may
 * leave the stream open after it.
 */
export const streamReader = () => {
  let answer: JsonObject | undefined;
  const parser = Sse.makeParser((event) => {
    if (answer === undefined && event._tag === "Event") {
      const message = jsonOf(event.data);
      if (answersUs(message)) {
        answer = message;
      }
    }
  });
  const decoder = new TextDecoder();
  return {
    feed: (bytes: Uint8Array): boolean => {
      parser.feed(decoder.decode(bytes, { stream: true }));
      return answer !== undefined;
    },
    finish: () => {
      // An event the stream broke off in is no answer: its JSON does not parse.
      parser.feed(`${decoder.decode()}\n\n`);
      return answer;
    },
  };
};

/** An answer as it arrived, its body read whole. */
export interface Arrived {
  readonly body: Uint8Array;
  readonly status: number;
  readonly streamed: boolean;
}

const bodyOf = ({ body, streamed }: Arrived): Json | undefined => {
  if (!streamed) {
    return jsonOf(Buffer.from(body).toString("utf-8"));
  }
  const reader = streamReader();
  reader.feed(body);
  return reader.finish();
};

const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const REQUEST_TIMEOUT = 408;
const TOO_MANY = 429;
const CLIENT_CLOSED = 499;
const SERVER_ERROR = 500;

/** Whether a status says that the request was refused, so that nothing of it was done. */
const refuses = (status: number): boolean =>
  status >= BAD_REQUEST &&
  status < SERVER_ERROR &&
  status !== REQUEST_TIMEOUT &&
  status !== TOO_MANY &&
  status !== CLIENT_CLOSED;

// JSON-RPC's and MCP's codes for a request that was not run.
const NO_FORMS = -32_021;
const INTERNAL_ERROR = -32_603;
const UNKNOWN_METHOD = -32_601;
const UNKNOWN_TOOL = new Set([UNKNOWN_METHOD, -32_602]);
const NOT_RUN = new Set([-32_700, -32_600, -32_020, -32_022, ...UNKNOWN_TOOL]);

/**
 * A JSON-RPC error's code. An API's own error has one too, an HTTP status: a message that does not
 * say it is JSON-RPC counts as such only by a negative code, which no status is.
 */
const errorCode = (message: JsonObject | undefined): number | undefined => {
  const code = message === undefined ? undefined : at(message, "/error/code");
  return isNumber(code) && (message?.jsonrpc === "2.0" || code < 0)
    ? code
    : undefined;
};

/** Whether a JSON-RPC error leaves open that the tool ran: every code but those that say it did not. */
const mayHaveRunAt = (rpc: number | undefined): boolean =>
  rpc !== undefined && !NOT_RUN.has(rpc);

/** Whether a message holds a tool's result, whatever status it came with. */
const holdsResult = (message: JsonObject | undefined): boolean =>
  message !== undefined && Array.isArray(at(message, "/result/content"));

type Says = NonNullable<ServiceTools["errors"]>["person"];

const saysSo = (says: Says, code: string, text: string | undefined) =>
  says !== undefined &&
  (says.codes.includes(code) ||
    (text !== undefined && says.texts?.includes(text) === true));

/**
 * Who a code, else a sentence, says refused the call. Every code is asked before any sentence: the
 * sentence is a fallback for a server that left its code out.
 */
const refusedBy = (
  { errors }: ServiceTools,
  code: string,
  text: string | undefined
): "person" | "administrator" | "limit" | undefined => {
  const who = ["person", "administrator", "limit"] as const;
  return (
    who.find((each) => saysSo(errors?.[each], code, undefined)) ??
    who.find((each) => saysSo(errors?.[each], code, text))
  );
};

/** A refusal by its code or sentence; a limit reached on the way may have come after the act. */
const refused = (by: "person" | "administrator" | "limit"): ToolOutcome => ({
  _tag: "refused",
  by,
  mayHaveRun: by === "limit",
});

const QUESTION: ToolOutcome = {
  _tag: "refused",
  by: "question",
  mayHaveRun: false,
};

/** A request the server refused as HTTP does, before it ran anything. */
const judgeRefusal = (
  service: Service,
  tools: ServiceTools,
  status: number,
  body: Json | undefined,
  rpc: number | undefined
): ToolOutcome => {
  // The body is the service's own refusal, as its API writes one.
  const code = codeIn(service, { body }) ?? "other";
  const by = refusedBy(tools, code, undefined);
  return by === undefined
    ? {
        _tag: "failed",
        code,
        // What the server says in JSON-RPC counts, whatever status it chose for that.
        mayHaveRun: mayHaveRunAt(rpc),
        maybeGone:
          !mayHaveRunAt(rpc) &&
          (status === NOT_FOUND ||
            (rpc !== undefined && UNKNOWN_TOOL.has(rpc))),
        nowhere: status === NOT_FOUND || rpc === UNKNOWN_METHOD,
        status,
      }
    : refused(by);
};

/** The first text of a result, where a server says in words why the call failed. */
const textIn = (result: Json): string | undefined => {
  const text = at(result, "/content/0/text");
  return isText(text) ? text.trim() : undefined;
};

/** A result that says the tool failed (`isError`). */
const judgeFailure = (tools: ServiceTools, result: Json): ToolOutcome => {
  const { errors } = tools;
  const code =
    (errors === undefined ? undefined : codeIn({ errors }, { body: result })) ??
    "other";
  const by = refusedBy(tools, code, textIn(result));
  if (by !== undefined) {
    return refused(by);
  }
  const said =
    errors?.status_at === undefined ? undefined : at(result, errors.status_at);
  const status = Schema.is(Schema.Int)(said) ? said : undefined;
  return {
    _tag: "failed",
    code,
    // Only a refusal's own status says that nothing was done; no status, or a fault, does not.
    mayHaveRun: status === undefined || !refuses(status),
    maybeGone: false,
    nowhere: false,
    status:
      status !== undefined && status >= BAD_REQUEST ? status : BAD_REQUEST,
  };
};

const judgeResult = (tools: ServiceTools, result: Json): ToolOutcome => {
  if (!isObject(result)) {
    return UNCLEAR;
  }
  const { content, isError, resultType, structuredContent } = result;
  if (resultType === "input_required") {
    return { _tag: "asks", result };
  }
  // A kind of result this protocol does not have must not be read as one it has.
  if (resultType !== undefined && resultType !== "complete") {
    return UNCLEAR;
  }
  if (isError === true) {
    return judgeFailure(tools, result);
  }
  if (isError !== undefined && isError !== false) {
    return UNCLEAR;
  }
  if (!Array.isArray(content)) {
    return UNCLEAR;
  }
  return structuredContent === undefined
    ? { _tag: "answered", content }
    : { _tag: "answered", content, structured: structuredContent };
};

/** What the answer to one tools/call means. */
export const judge = (
  service: Service,
  tools: ServiceTools,
  arrived: Arrived
): ToolOutcome => {
  const { status } = arrived;
  const body = bodyOf(arrived);
  const message = answersUs(body) ? body : undefined;
  if (status >= 300 && status < BAD_REQUEST) {
    return { _tag: "redirected", status };
  }
  if (status === TOO_MANY) {
    return refused("limit");
  }
  const rpc = errorCode(message);
  if (refuses(status)) {
    // A status that refuses beside a tool's result says two things: neither is relied on.
    if (holdsResult(message)) {
      return UNCLEAR;
    }
    // A 401 says that the request was not applied, unless the server adds that it broke.
    if (status === UNAUTHORIZED && rpc !== INTERNAL_ERROR) {
      return { _tag: "unauthorized" };
    }
    return rpc === NO_FORMS
      ? QUESTION
      : judgeRefusal(service, tools, status, body, rpc);
  }
  if (status !== 200 || message === undefined) {
    return UNCLEAR;
  }
  // Never both: what holds a result beside an error is neither.
  if (message.result !== undefined && message.error !== undefined) {
    return UNCLEAR;
  }
  if (rpc === NO_FORMS) {
    return QUESTION;
  }
  if (Predicate.isNotUndefined(message.error)) {
    const ran = rpc === undefined || mayHaveRunAt(rpc);
    return {
      _tag: "failed",
      code: "other",
      mayHaveRun: ran,
      maybeGone: rpc !== undefined && UNKNOWN_TOOL.has(rpc),
      nowhere: rpc === UNKNOWN_METHOD,
      status: ran ? SERVER_ERROR : BAD_REQUEST,
    };
  }
  return message.result === undefined
    ? UNCLEAR
    : judgeResult(tools, message.result);
};

/** Whether an answer settles that nothing was done. */
export const nothingDone = (outcome: ToolOutcome): boolean => {
  if (outcome._tag === "refused" || outcome._tag === "failed") {
    return !outcome.mayHaveRun;
  }
  return outcome._tag === "unauthorized" || outcome._tag === "asks";
};

/** Whether the server's own list, read whole, no longer names the tool. */
export const listedWithout = (arrived: Arrived, tool: string): boolean => {
  const body = bodyOf(arrived);
  if (arrived.status !== 200 || !answersUs(body)) {
    return false;
  }
  const listed = at(body, "/result/tools");
  return (
    Array.isArray(listed) &&
    // A list with more pages does not say what it lacks.
    at(body, "/result/nextCursor") === undefined &&
    !listed.some((each: Json) => isObject(each) && each.name === tool)
  );
};
