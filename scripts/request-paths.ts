// A worker with payloads off sends every value in a request path through connect's `params`: it
// writes `path: "/users/me/settings/sendAs/{email}", params: { email }`, and connect fills it in and
// records the template, so a person's words in a path (an address, a calendar id, a sheet's tab, a
// file in a repository) stay off the spans and failures of a process with payloads off. A path
// built by putting a value into it reaches them whole. Pure, so it is tested without a worker on
// disk; check-worker.ts reads the workers.
//
// Every worker whose `src/index.ts` imports `iii-effect/private` is held, a copy of
// `workers/sample-service` from its first commit. A request is what a call that sends one is given:
// a service kit's `send`, `sendForLimits` and `download` (`defineService`), `call(request, …)` with connect's
// contract, a site kit's `json`, `download` and `approvedJson` (`defineSite`), `call(json, …)` and
// `call(download, …)` with web-sessions' contracts, and a site's json steps (`{ do: "json" }`).
// Connect and web-sessions themselves forward what they are given. Its `path` is followed through the
// worker's source by request-path-flow.ts and must hold only what the worker wrote: literals,
// constants, a choice between them, and templates of those, `{name}` placeholders included. A
// value from a function's input, from a call of something outside the worker, or put together in a
// way it cannot read, fails. A worker whose paths hold only opaque ids may say so instead, with
// why, in a line of its `src/index.ts`: `// Request paths are ids only: <why>`.

import type { NodePath } from "@babel/traverse";

import { child, children } from "./request-path-ast.ts";
import { Flow } from "./request-path-flow.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** What a worker on the pending list may hold in its paths until it moves to `params`. */
export type Pending = "ids" | "words";

/** The line by which a worker's request paths hold opaque ids only, and why. */
export const OPT_OUT_PREFIX = "// Request paths are ids only: ";
const OPT_OUT = /^\/\/ Request paths are ids only:(?<reason>.*)$/mu;
const MIN_REASON = 20;
const ENTRY = "src/index.ts";
const PRIVATE_IMPORT =
  /^import\s+(?:[^;]*?\bfrom\s+)?["']iii-effect\/private["'];?\s*$/mu;
const SHOWN = 80;

const entryOf = (files: readonly SourceFile[]) =>
  files.find((file) => file.path === ENTRY)?.text ?? "";

/** Whether the worker keeps payloads out of traces, which holds it to this rule. */
export const isPrivate = (files: readonly SourceFile[]): boolean =>
  PRIVATE_IMPORT.test(entryOf(files));

/** The reason a worker gives for paths of ids only; "" when the line gives none worth reading. */
const optOut = (files: readonly SourceFile[]): string | undefined =>
  OPT_OUT.exec(entryOf(files))?.groups?.reason?.trim();

/** Who a request goes to: connect, or web-sessions (a site's kit, its contracts, a json step). */
type Receiver = "connect" | "web-sessions";

/**
 * The methods of a service's kit (`defineService`) and a site's kit (`defineSite`) that send a
 * request, by the argument that is it, and who each kit sends to.
 */
const KIT_SENDS = new Map<
  string,
  { readonly to: Receiver; readonly methods: ReadonlyMap<string, number> }
>([
  [
    "defineService",
    {
      methods: new Map([
        ["download", 0],
        ["send", 0],
        ["sendForLimits", 0],
      ]),
      to: "connect",
    },
  ],
  [
    "defineSite",
    {
      methods: new Map([
        ["approvedJson", 1],
        ["download", 0],
        ["json", 0],
      ]),
      to: "web-sessions",
    },
  ],
]);

/** The contracts whose call sends a request (`call(request, …)` and web-sessions' own), and who to. */
const CONTRACT_SENDS = new Map<
  string,
  { readonly to: Receiver; readonly names: readonly string[] }
>([
  ["connect/contracts", { names: ["request"], to: "connect" }],
  [
    "web-sessions/contracts",
    { names: ["download", "json"], to: "web-sessions" },
  ],
]);

type Sent = { readonly request: NodePath; readonly to: Receiver } | undefined;

/** The request a kit's method sends (`service.send(…)`, `site.json(…)`), and to whom. */
const kitSent = (
  flow: Flow,
  call: NodePath,
  file: string,
  method: string
): Sent => {
  const object = child(child(call, "callee") ?? call, "object");
  const kit = object === undefined ? undefined : flow.madeBy(object, file);
  const sends = kit === undefined ? undefined : KIT_SENDS.get(kit);
  const index = sends?.methods.get(method);
  const request =
    index === undefined ? undefined : children(call, "arguments")[index];
  return request === undefined || sends === undefined
    ? undefined
    : { request, to: sends.to };
};

/** The request `call(<contract>, …)` sends with connect's or web-sessions' contract, and to whom. */
const contractSent = (call: NodePath): Sent => {
  const [contract, request] = children(call, "arguments");
  const imported =
    contract === undefined ? undefined : Flow.packageImport(contract);
  if (imported === undefined || request === undefined) {
    return undefined;
  }
  const sends = CONTRACT_SENDS.get(imported.source);
  return sends?.names.includes(imported.name) === true
    ? { request, to: sends.to }
    : undefined;
};

/** The request a call sends, and to whom, when it is a call of connect's or web-sessions' that sends one. */
const requestSent = (flow: Flow, call: NodePath, file: string): Sent => {
  const { node } = call;
  if (node.type !== "CallExpression") {
    return undefined;
  }
  const { callee } = node;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return kitSent(flow, call, file, callee.property.name);
  }
  return callee.type === "Identifier" && callee.name === "call"
    ? contractSent(call)
    : undefined;
};

/** Whether an object is a json step of a site's run: `{ do: "json", path }`. */
const isJsonStep = (object: NodePath): boolean =>
  object.node.type === "ObjectExpression" &&
  object.node.properties.some(
    (property) =>
      property.type === "ObjectProperty" &&
      !property.computed &&
      property.key.type === "Identifier" &&
      property.key.name === "do" &&
      property.value.type === "StringLiteral" &&
      property.value.value === "json"
  );

const lineOf = (at: NodePath) => at.node.loc?.start.line ?? 0;

/** Each request in the worker whose path holds a value, as `file:line: …`. */
export const valuesInPaths = (files: readonly SourceFile[]): string[] => {
  const flow = new Flow(files);
  const found: string[] = [...flow.unparsed];
  const judge = (request: NodePath, file: string) => {
    const read = flow.property(request, ["path"], file);
    if (read === "absent") {
      found.push(
        `${file}:${lineOf(request)}: a request's path cannot be read (it comes from something outside the worker, or a spread the check does not follow)`
      );
      return;
    }
    if (read.fixed) {
      return;
    }
    const text = read.at.toString().replaceAll(/\s+/gu, " ");
    const where =
      read.file === file && lineOf(read.at) === lineOf(request)
        ? ""
        : `, from ${read.file}:${lineOf(read.at)}`;
    found.push(
      `${file}:${lineOf(request)}: a request's path holds a value (${text.slice(0, SHOWN)}${where})`
    );
  };
  for (const module of flow.modules.values()) {
    module.program.traverse({
      CallExpression(call) {
        const sent = requestSent(flow, call, module.file);
        if (sent !== undefined) {
          judge(sent.request, module.file);
        }
      },
      ObjectExpression(object) {
        if (isJsonStep(object)) {
          judge(object, module.file);
        }
      },
    });
  }
  return found;
};

/** Where each request the worker hands web-sessions is written, as `file` and character range. */
export const siteRequests = (
  files: readonly SourceFile[]
): {
  readonly file: string;
  readonly start: number;
  readonly end: number;
}[] => {
  const flow = new Flow(files);
  const found: { file: string; start: number; end: number }[] = [];
  const at = (request: NodePath, file: string) => {
    found.push({
      end: request.node.end ?? 0,
      file,
      start: request.node.start ?? 0,
    });
  };
  for (const module of flow.modules.values()) {
    module.program.traverse({
      CallExpression(call) {
        const sent = requestSent(flow, call, module.file);
        if (sent?.to === "web-sessions") {
          at(sent.request, module.file);
        }
      },
      ObjectExpression(object) {
        if (isJsonStep(object)) {
          at(object, module.file);
        }
      },
    });
  }
  return found;
};

const FIX =
  'Fix: put each value in params and {name} where it goes: path: "/items/{id}", params: { id }; a value of several segments is {name*}, a path a caller gave whole {+name} after a fixed prefix';

/**
 * What is wrong with a worker's request paths: none for a worker with payloads on; for one on the
 * pending list, only that it no longer needs to be; else each path that holds a value.
 */
export const requestPathProblems = (
  name: string,
  files: readonly SourceFile[],
  pending: Pending | undefined
): string[] => {
  const listed = `scripts/request-paths-pending.json lists ${name} as ${pending ?? ""}`;
  if (!isPrivate(files)) {
    return pending === undefined
      ? []
      : [`${listed}, but it keeps payloads on. Fix: take it off the list`];
  }
  const reason = optOut(files);
  if (reason !== undefined) {
    if (reason.length < MIN_REASON) {
      return [
        `${ENTRY} says its request paths are ids only without saying why. Fix: ${OPT_OUT_PREFIX}<why, in a sentence>`,
      ];
    }
    return pending === undefined
      ? []
      : [
          `${listed}, but ${ENTRY} opts out with a reason. Fix: take it off the list`,
        ];
  }
  const found = valuesInPaths(files);
  if (pending !== undefined) {
    return found.length === 0
      ? [
          `${listed}, and no request path of it holds a value now. Fix: take it off the list`,
        ]
      : [];
  }
  return found.map((problem) => `${problem}. ${FIX}`);
};
