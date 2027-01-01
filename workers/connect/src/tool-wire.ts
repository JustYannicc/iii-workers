// One exchange with a service's MCP server: stateless MCP over HTTP, one POST a request
// (https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http). The
// sign-in goes to the one address the description names, and no redirect is followed. The request,
// the answer's size, the token blanked in it and the span that names no address are those of
// api.ts.
import { Effect, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  contentTypeOf,
  credential,
  kindOf,
  manual,
  readCapped,
  scrubAll,
  secretUser,
} from "./api.ts";
import { AnswerTooLarge } from "./contracts.ts";
import type { callTool, Service } from "./contracts.ts";
import { noClearAnswer, unavailable } from "./failures.ts";
import { nameOf, say } from "./said.ts";
import type { ServiceTools } from "./service-tools.ts";
import { settings } from "./settings.ts";
import { CALL_ID, streamReader } from "./tool-answer.ts";
import type { Arrived } from "./tool-answer.ts";
import type { ToolAnswered } from "./tool-question.ts";
import type { ToolSignIn } from "./tool-sign-in.ts";
import { traceWithoutUrl } from "./traced.ts";

export const PROTOCOL = "2026-07-28";

/** What is asked of the server. */
export type Ask =
  | (Pick<typeof callTool.input.Type, "arguments" | "tool"> & {
      /** The person's answer to the question this very call was asked. */
      readonly answered?: ToolAnswered | undefined;
      /** Whether the server may ask the person with a form. */
      readonly forms: boolean;
      readonly method: "tools/call";
    })
  | { readonly method: "tools/list" };

/** Sent with every request, since the server remembers none: whether connect can show a form. */
const metaOf = (forms: boolean) => ({
  "io.modelcontextprotocol/clientCapabilities": forms
    ? { elicitation: { form: {} } }
    : {},
  "io.modelcontextprotocol/clientInfo": { name: "iii", version: "1.0.0" },
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
});

const paramsOf = (ask: Ask) =>
  ask.method === "tools/call"
    ? {
        _meta: metaOf(ask.forms),
        arguments: ask.arguments,
        name: ask.tool,
        ...ask.answered,
      }
    : { _meta: metaOf(false) };

const HEADERS = {
  accept: "application/json, text/event-stream",
  // The language of the sentences a description may list (api.tools.errors).
  "accept-language": "en-US",
  "mcp-protocol-version": PROTOCOL,
};

const requestTo = (tools: ServiceTools, ask: Ask) => {
  const request = HttpClientRequest.post(tools.url).pipe(
    HttpClientRequest.setHeaders({ ...HEADERS, "mcp-method": ask.method }),
    HttpClientRequest.bodyJsonUnsafe({
      id: CALL_ID,
      jsonrpc: "2.0",
      method: ask.method,
      params: paramsOf(ask),
    })
  );
  return ask.method === "tools/call"
    ? request.pipe(HttpClientRequest.setHeader("mcp-name", ask.tool))
    : request;
};

// The steps before a request goes out, as the OS and the HTTP client name them.
const NotConnected = Schema.Union([
  Schema.Struct({ syscall: Schema.Literals(["connect", "getaddrinfo"]) }),
  Schema.Struct({ code: Schema.Literal("UND_ERR_CONNECT_TIMEOUT") }),
]);
const isNotConnected = Schema.is(NotConnected);

/** Whether a failure says that no connection was made, so that nothing went out. */
const neverConnected = (failure: Error): boolean => {
  if (failure instanceof AggregateError) {
    return (
      failure.errors.length > 0 &&
      failure.errors.every((each) => isNotConnected(each))
    );
  }
  return (
    isNotConnected(failure) ||
    (failure.cause instanceof Error && neverConnected(failure.cause))
  );
};

/** What came back, with the wait the server asked for. */
export interface Received extends Arrived {
  readonly retryAfter: string | undefined;
}

/**
 * Sends one request as `signIn` and reads what comes back, whatever its status. It fails only when
 * no answer came: unavailable when no connection was made, else with `may_have_run`.
 */
export const exchange = Effect.fn("connect.tools.exchange")(function* exchange(
  service: Service,
  tools: ServiceTools,
  { token }: ToolSignIn,
  ask: Ask
) {
  const client = yield* HttpClient.HttpClient;
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  const tooLarge = (bytes: number) =>
    new AnswerTooLarge({
      bytes,
      may_have_run: true,
      most,
      service: service.id,
    });
  const received = Effect.gen(function* received() {
    const response = yield* manual(
      client.execute(requestTo(tools, ask).pipe(credential(service, token)))
    );
    const { headers, status } = response;
    const announced = Number(headers["content-length"] ?? Number.NaN);
    if (announced > most) {
      return yield* tooLarge(announced);
    }
    const streamed =
      contentTypeOf(headers["content-type"])?.startsWith(
        "text/event-stream"
      ) === true;
    // A server may leave the stream open behind its answer.
    const reader = streamReader();
    const body = scrubAll(
      yield* readCapped(
        streamed
          ? {
              stream: response.stream.pipe(
                Stream.takeUntil((chunk) => reader.feed(chunk))
              ),
            }
          : response,
        most,
        tooLarge
      ),
      [token],
      secretUser(service, token)
    );
    return {
      body,
      retryAfter: headers["retry-after"],
      status,
      streamed,
    } satisfies Received;
  }).pipe(
    Effect.catchIf(
      (failure) => failure._tag !== "AnswerTooLarge",
      (failure) =>
        Effect.fail(
          neverConnected(failure)
            ? unavailable(
                service.id,
                say("api.not-answered", {
                  kind: kindOf(failure),
                  service: nameOf(service),
                })
              )
            : noClearAnswer(
                service.id,
                say("tools.unclear", {
                  kind: say("tools.cut", { service: nameOf(service) }),
                })
              )
        )
    )
  );
  return yield* traceWithoutUrl("POST", undefined, received);
});
