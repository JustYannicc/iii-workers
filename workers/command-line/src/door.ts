// The one way out for a tool: each request it makes comes here, is judged, and is sent through
// connect as the account of this run. What the tool put in place of a sign-in is dropped inside its
// container and never arrives; connect adds the real one, and it never comes back here.
import { request } from "connect/contracts";
import { ServiceUnavailable } from "connect/service-contract";
import type { AccountNotFound, SignInRequired } from "connect/service-contract";
import { Effect, Option, Predicate, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { ToolNotRun } from "./contracts.ts";
import type { read, ToolName } from "./contracts.ts";
import type { Ask, Reply } from "./frames.ts";
import { holdsBlank, isNote, maskedBody } from "./masking.ts";
import { isOpen } from "./open.ts";
import { TEMPLATES, TOOLS } from "./tools.ts";

export type Stopped = (typeof read.output.Type)["stopped"][number]["why"];

/** Connect did not answer: nothing a caller can fix, and it says nothing about the account. */
export const connectSilent = (service: string) =>
  new ServiceUnavailable({
    reason: "iii's part that keeps the accounts did not answer.",
    service,
  });

/** What ends a run: only a person, or whoever runs the machine, can do something about it. */
export type Broken =
  | AccountNotFound
  | ServiceUnavailable
  | SignInRequired
  | ToolNotRun;

const WHY: Readonly<Record<Stopped, string>> = {
  altered:
    "The service answered, but iii could not hand on this file or text just as it came. If this was a change, it was made.",
  led_away:
    "This was not carried out: the service asked for it at another address, and iii does not send it there.",
  not_open:
    "iii did not send this request: a tool may not reach this address, or not in this way.",
  not_passed: "iii cannot pass this form of request on.",
  redirected:
    "This change was sent and may have been made. The service answered with another address, which iii does not go to for a change: read what is there now.",
  too_large:
    "The request was sent, but its answer is larger than iii passes on.",
  would_change:
    "iii did not send this request: this run may only read, and it would change something.",
};

const refusal = (why: Stopped) => ({
  reply: {
    body: Buffer.from(
      JSON.stringify({ error: { message: WHY[why] }, message: WHY[why] })
    ).toString("base64"),
    headers: { "content-type": "application/json" },
    status: 403,
  } satisfies Reply,
  stopped: why,
});

const METHODS = {
  DELETE: "DELETE",
  GET: "GET",
  // Answered as the GET it stands for; the container's side sends no body back for it.
  HEAD: "GET",
  PATCH: "PATCH",
  POST: "POST",
  PUT: "PUT",
} as const;
const isMethod = (method: string): method is keyof typeof METHODS =>
  Object.hasOwn(METHODS, method);

/** A part that says more than one name once it is read again: a step up, or another encoding. */
const isPlain = (part: string) =>
  !/%[0-9a-f]{2}/iu.test(part) &&
  !part.split(/[/\\]/u).some((piece) => piece === "." || piece === "..");

// A base only to read the address by; nothing is fetched from it.
const INSIDE = "http://127.0.0.1";

/** Names that make a request somebody else's, another method, or signed in another way. */
const NEVER = new Set([
  "_method",
  "access_token",
  "job_token",
  "private_token",
  "sudo",
]);

const readBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
);

/** The names a request gives values to, in its address and in its body, JSON or a form. */
const namesIn = (search: URLSearchParams, body: string) => {
  const text = Buffer.from(body, "base64").toString("utf-8");
  const fields = Option.match(readBody(text), {
    onNone: () => [...new URLSearchParams(text).keys()],
    onSome: Object.keys,
  });
  return [...search.keys(), ...fields];
};

/** Whether every part of an address is well encoded: one that is not is read in several ways. */
const isEncoded = (pathname: string) => !/%(?![0-9a-f]{2})/iu.test(pathname);

/** The query as connect takes it: every name once. */
const queryOf = (search: URLSearchParams) => {
  const names = [...search.keys()];
  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : undefined;
};

/** The redirects that ask for the same request again: whatever was asked for is not done yet. */
const REPEATS = new Set([307, 308]);
/** The others: what was asked for may be done, and its answer is elsewhere. */
const MOVES_ON = new Set([301, 302, 303]);

/**
 * Why a redirect ends here instead of going to the tool. A change is made where the person said and
 * nowhere else: some tools send a change again to wherever any redirect leads, so none sees one. A
 * read ends here when it leads out of the service, unless it is a file, which connect fetches there.
 */
const endsHere = (
  method: string,
  status: number,
  redirect: string | null
): Stopped | undefined => {
  const isChange = method !== "GET";
  if (!(REPEATS.has(status) || MOVES_ON.has(status))) {
    return undefined;
  }
  if (isChange) {
    return REPEATS.has(status) ? "led_away" : "redirected";
  }
  return redirect === null ? "led_away" : undefined;
};

/** A request, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface Passed {
  /** Whether something in the answer was blanked. */
  readonly altered?: boolean;
  readonly reply: Reply;
  readonly stopped?: Stopped;
}

export interface Run {
  readonly account: string;
  /** Whether a person approved this command, so that it may change something. */
  readonly mayChange: boolean;
  readonly tool: ToolName;
}

/** One request of a tool, sent as the run's account or answered here with why it was not. */
export const passOn = (
  run: Run,
  ask: Ask
): Effect.Effect<Passed, Broken, IIIWorker> => {
  const tool = TOOLS[run.tool];
  const { method } = ask;
  if (!isMethod(method) || !URL.canParse(ask.url, INSIDE)) {
    return Effect.succeed(refusal("not_passed"));
  }
  const { origin, pathname, searchParams } = new URL(ask.url, INSIDE);
  const at = tool.at(pathname);
  const query = queryOf(searchParams);
  if (
    origin !== INSIDE ||
    at === undefined ||
    query === undefined ||
    !at.parts.every(isPlain) ||
    !isEncoded(pathname) ||
    // A log as lines: connect passes on whole answers, and the tool would show nothing for it.
    searchParams.get("format") === "lines" ||
    // A form in parts is an upload, and there are no files here.
    /^multipart\//iu.test(ask.content_type) ||
    namesIn(searchParams, ask.body).some((name) =>
      NEVER.has(name.replaceAll(/[[\]]/gu, "").toLowerCase())
    )
  ) {
    return Effect.succeed(refusal("not_passed"));
  }
  if (!isOpen(run.tool, METHODS[method], at.parts)) {
    return Effect.succeed(refusal("not_open"));
  }
  if (!run.mayChange && METHODS[method] !== "GET") {
    return Effect.succeed(refusal("would_change"));
  }
  // A package's page is public, its dependencies are named like credentials (js-tokens), and npm
  // writes the page it read back.
  const shownOf =
    at.template === "package" ? (body: string) => body : maskedBody;
  const asked: Mutable<typeof request.input.Type> = {
    account: run.account,
    answer: "base64",
    method: METHODS[method],
    params: at.params,
    path: TEMPLATES[at.template],
    query,
    redirects: at.template === "file" ? "away" : "none",
    service: tool.service,
  };
  if (ask.accept !== "") {
    asked.accept = ask.accept;
  }
  if (ask.body !== "" && METHODS[method] !== "GET") {
    asked.body_base64 = ask.body;
    asked.content_type = ask.content_type || "application/octet-stream";
  }
  return call(request, asked, { reads: METHODS[method] === "GET" }).pipe(
    Effect.flatMap((answer): Effect.Effect<Passed, ServiceUnavailable> => {
      const { blanked, body, content_type: type, redirect, status } = answer;
      if (redirect === undefined) {
        // Connect did not say where the answer is from, so it may be from an address not on the list.
        return Effect.fail(
          new ServiceUnavailable({
            reason:
              "iii's part that keeps the accounts is older than this one. Update it.",
            service: tool.serviceName,
          })
        );
      }
      const why = endsHere(METHODS[method], status, redirect);
      if (why !== undefined) {
        return Effect.succeed(refusal(why));
      }
      const sent = Predicate.isString(body) ? body : "";
      // Connect writes most JSON anew, and a blank in it shows. In a file or a text nothing says that
      // it was changed, and a note may stand in place of all of it. An error's text is neither.
      if (
        blanked === true &&
        status < 300 &&
        (at.template === "file" || !/json/iu.test(type ?? "") || isNote(sent))
      ) {
        return Effect.succeed(refusal("altered"));
      }
      const { location: _elsewhere, ...headers } = answer.headers ?? {};
      const given: Mutable<Reply["headers"]> = headers;
      if (type !== undefined && type !== null) {
        given["content-type"] = type;
      }
      // Not followed: the tool asks for it itself, and that comes through here as any request does.
      if (redirect !== null) {
        given.location = redirect;
      }
      const shown = shownOf(sent);
      return Effect.succeed({
        altered: (blanked === true || shown !== sent) && holdsBlank(shown),
        reply: {
          body: shown,
          headers: given,
          status,
        },
      });
    }),
    // Swallowed on purpose: the tool is told in its answer, and the run lists it under stopped.
    Effect.catchTags({
      AnswerTooLarge: () => Effect.succeed(refusal("too_large")),
      CallFailed: () => Effect.fail(connectSilent(tool.serviceName)),
      // Whoever runs the engine has not listed this worker beside the service.
      NotOwner: () =>
        Effect.fail(new ToolNotRun({ reason: "not_listed", tool: run.tool })),
      RequestRefused: () => Effect.succeed(refusal("not_passed")),
      UnknownService: () =>
        Effect.fail(new ToolNotRun({ reason: "not_set_up", tool: run.tool })),
    })
  );
};
