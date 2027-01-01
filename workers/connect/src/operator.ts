// What only whoever runs the engine decides, kept out of settings: any worker on the engine can
// write a settings entry, but only the server definition sets a worker's environment.
//
// CONNECT_DELIVER_TO   JSON, for each service id the stock workers its credential may be handed
//                      to: {"slack": ["slack"]}. Unset: nothing is handed to anyone.
// CONNECT_ALLOW_LOGINS The Tailscale logins (Tailscale-User-Login, as `tailscale serve` sets it
//                      for the published page) that may allow a delivery and make a coding agent's
//                      key, separated by spaces or commas. Unset: nobody can do either.
// CONNECT_HTTP_WORKER  The worker connect's pages answer through, by the engine's name for it: a
//                      page called by any other worker answers nothing. Unset: http.
// CONNECT_HTTP_ADDRESS Where the http worker listens on the engine's own machine, which connect
//                      makes sure iii's web worker cannot fetch while a person may use its pages. Unset:
//                      http://127.0.0.1:3111, the http worker's default.
// CONNECT_MCP_ADD      Default public_only requires mcp-client to refuse private addresses. Choose on for any client.
// CONNECT_MCP_PUBLIC_URL The HTTPS address a coding agent uses for iii's MCP door. Unset: none.
// CONNECT_OWN_CHATS    JSON, the names of iii's own chats that ask the MCP door, such as
//                      ["Codex in iii"]: connect makes each one's key itself at start
//                      (own-chat-keys.ts), and each can use everything the door offers. Unset: none.
// CONNECT_CONSOLE_URLS The addresses iii's console is opened at, separated by spaces or commas, the
//                      main one first: where a browser may be sent after a sign-in. Unset: a
//                      sign-in ends on connect's own page.
// CONNECT_WEB_SESSION_KEEPERS The workers that keep a web account's session, by the engine's
//                      name for them, separated by spaces or commas. Unset: web-sessions.
// CONNECT_OWNER_READS  The key services whose own worker may read their key (auth.read_by: owner),
//                      by service id, separated by spaces or commas. Unset: none.
// CONNECT_SENDERS      JSON, for each service id the workers besides its own that may send requests as
//                      its accounts: {"gmail": ["newsletter"]}. Unset: a service's own worker alone.
//                      It opens neither key material (connect::request-secret) nor a service only
//                      its owner reads.
// CONNECT_SIGN_IN_HERE_LOOPBACK 1 lets a sign-in open in iii's browser with public_url an http
//                      address on this machine (127.0.0.1, localhost), for a scratch engine. Unset:
//                      only an https public_url.
// CONNECT_AGENT_SIGN_IN 1 lets an account be signed in once more for agents, where a service's own
//                      tools take only an app marked for them (Google). Unset: nothing of it is
//                      offered, and nothing is asked for.
// CONNECT_TOOL_QUESTIONS 1 where a gate on this engine can show a person the question a service asks
//                      before it runs a tool, and signs what they chose (tool-questions.ts).
//                      Unset, or without the deployment's receipt key (approval-receipt.pub): no
//                      service is told that it can ask, and it refuses such a call.
// CONNECT_DESCRIPTIONS_FILE A JSON file, relative to connect's working directory or absolute, of
//                      services no worker registers: { "services": [ { "owner", "version"?,
//                      "description", "store_as"?: { "secret", "readers": [] | [owner] },
//                      "kind"?: "key" | "one_time" } ] }. Read once at start, by
//                      declared-entries.ts; no function writes it. Unset: nothing is declared.
// CONNECT_DECLARED_LOOPBACK 1 lets a declared service be reached over plain HTTP on this machine
//                      (127.0.0.1, localhost), for tests and a scratch engine; no other near
//                      address. Unset: every declared address is HTTPS to a host on the internet.
// CONNECT_GITHUB_CLI   GitHub's command line tool, gh, relative to connect's working directory or
//                      absolute: connect runs it to sign a person in to GitHub (client.type
//                      github_cli). Unset: gh, as PATH finds it.
// CONNECT_GITHUB_RUNNER_SOCKET Where connect listens for the service on this machine that runs
//                      GitHub's jobs: an absolute path in a folder only the two can enter
//                      (github-runner-socket.ts). Unset: nowhere.
// CONNECT_GITHUB_RUNNER_REPOSITORIES The private repositories a runner may be registered at, JSON
//                      by full name with GitHub's number of each: {"owner/name": 123}. Unset or
//                      empty: none, and no socket.
import { Context, Effect, Layer, Option, Schema } from "effect";

import { publicAddress } from "./addresses.ts";
import { consolesFrom } from "./consoles.ts";
import { McpClient } from "./contracts.ts";
import { hasHostLabels } from "./site-rules.ts";
import { tailnetOf } from "./sites.ts";

type McpEndpoint = { readonly url: string } | { readonly invalid: string };

export interface OperatorChoices {
  /** Whether an account may have a sign-in for agents beside its own. */
  readonly agentSignIn: boolean;
  readonly deliverTo: Readonly<Record<string, readonly string[]>>;
  readonly allowLogins: readonly string[];
  readonly httpWorker: string;
  /** null when CONNECT_HTTP_ADDRESS is set to something that is not an address. */
  readonly httpAddress: string | null;
  readonly mcpAdd: "on" | "public_only";
  readonly mcpEndpoint: McpEndpoint | undefined;
  /** iii's own chats that connect makes a key for the MCP door for, by name. */
  readonly ownChats: readonly string[];
  /** The addresses iii's console is opened at, the main one first (consoles.ts). */
  readonly consoles: readonly string[];
  readonly webKeepers: readonly string[];
  readonly ownerReads: readonly string[];
  /** The workers besides a service's own that may send as its accounts, by service id. */
  readonly senders: Readonly<Record<string, readonly string[]>>;
  /** Whether an http public_url on this machine may carry a sign-in in iii's browser. */
  readonly signInHereLoopback: boolean;
  /** Whether a gate here can show a person a service's question. */
  readonly toolQuestions: boolean;
}

const HTTP_ADDRESS = "http://127.0.0.1:3111";

const mcpEndpointOf = (given: string | undefined): McpEndpoint | undefined => {
  const value = (given ?? "").trim();
  if (value === "") {
    return;
  }
  const url = URL.parse(value);
  if (!url || /[\\\s]/u.test(value)) {
    return { invalid: "invalid_url" };
  }
  if (url.protocol !== "https:") {
    return { invalid: "not_https" };
  }
  // URL accepts missing slashes and drops empty userinfo, query and fragment delimiters.
  if (!/^https:\/\/[^/]/iu.test(value)) {
    return { invalid: "invalid_url" };
  }
  if (/^https:\/\/[^/?#]*@/iu.test(value)) {
    return { invalid: "userinfo" };
  }
  if (value.includes("?")) {
    return { invalid: "query" };
  }
  if (value.includes("#")) {
    return { invalid: "fragment" };
  }
  const host = url.hostname.replace(/\.$/u, "");
  if (!host.startsWith("[") && !hasHostLabels(host)) {
    return { invalid: "host" };
  }
  if (!publicAddress(value, false) && tailnetOf(url.origin).kind !== "set") {
    return { invalid: "host" };
  }
  return { url: value };
};

/** The http worker's own address, as an origin: the default when unset, null when not one. */
const httpAddressOf = (given: string | undefined) => {
  const value = (given ?? "").trim();
  if (value === "") {
    return HTTP_ADDRESS;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
};

export class Operator extends Context.Service<Operator, OperatorChoices>()(
  "connect/Operator"
) {}

const DeliverTo = Schema.Record(Schema.String, Schema.Array(Schema.String));

const sendersIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Array(Schema.String))
  )
);

/** Why CONNECT_SENDERS is ignored, when it is set and does not list workers by service id. */
export const sendersProblem = (given: string | undefined): string | undefined =>
  (given ?? "").trim() === "" || Option.isSome(sendersIn(given))
    ? undefined
    : "CONNECT_SENDERS is not JSON listing workers by service id; every service is sent for by its own worker alone";

/** At start, says so in the log when the list of senders cannot be read. */
export const sendersChecked = Layer.effectDiscard(
  Effect.suspend(() => {
    const problem = sendersProblem(process.env.CONNECT_SENDERS);
    return problem === undefined ? Effect.void : Effect.logWarning(problem);
  })
);

const ownChatsIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(McpClient.fields.label).check(Schema.isUnique())
  )
);

/** Why CONNECT_OWN_CHATS is ignored, when it is set and is no list of names. */
export const ownChatsProblem = (
  given: string | undefined
): string | undefined =>
  (given ?? "").trim() === "" || Option.isSome(ownChatsIn(given))
    ? undefined
    : "CONNECT_OWN_CHATS is not a JSON list of different names; no key is made for a chat of iii's";

/** At start, says so in the log when the list of iii's own chats cannot be read. */
export const ownChatsChecked = Layer.effectDiscard(
  Effect.suspend(() => {
    const problem = ownChatsProblem(process.env.CONNECT_OWN_CHATS);
    return problem === undefined ? Effect.void : Effect.logWarning(problem);
  })
);

/** Words separated by spaces or commas. */
const listOf = (given: string | undefined): string[] => [
  ...new Set(
    (given ?? "")
      .split(/[\s,]+/u)
      .map((word) => word.trim())
      .filter((word) => word !== "")
  ),
];

/** The operator's choices as the environment gives them; anything unreadable counts as none. */
export const operatorFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): OperatorChoices => {
  let deliverTo: Readonly<Record<string, readonly string[]>> = {};
  try {
    deliverTo = Schema.decodeUnknownSync(DeliverTo)(
      JSON.parse(env.CONNECT_DELIVER_TO ?? "{}")
    );
  } catch {
    deliverTo = {};
  }
  const allowLogins = listOf(env.CONNECT_ALLOW_LOGINS).map((login) =>
    login.toLowerCase()
  );
  const httpWorker = (env.CONNECT_HTTP_WORKER ?? "").trim();
  const keepers = listOf(env.CONNECT_WEB_SESSION_KEEPERS);
  return {
    agentSignIn: (env.CONNECT_AGENT_SIGN_IN ?? "").trim() === "1",
    allowLogins,
    consoles: consolesFrom(env.CONNECT_CONSOLE_URLS).consoles,
    deliverTo,
    httpAddress: httpAddressOf(env.CONNECT_HTTP_ADDRESS),
    httpWorker: httpWorker === "" ? "http" : httpWorker,
    mcpAdd: Schema.decodeUnknownSync(
      Schema.Literals(["on", "public_only"]).annotate({
        title: "CONNECT_MCP_ADD",
      })
    )(env.CONNECT_MCP_ADD ?? "public_only"),
    mcpEndpoint: mcpEndpointOf(env.CONNECT_MCP_PUBLIC_URL),
    ownChats: Option.getOrElse(ownChatsIn(env.CONNECT_OWN_CHATS), () => []),
    ownerReads: listOf(env.CONNECT_OWNER_READS),
    senders: Option.getOrElse(sendersIn(env.CONNECT_SENDERS), () => ({})),
    signInHereLoopback:
      (env.CONNECT_SIGN_IN_HERE_LOOPBACK ?? "").trim() === "1",
    toolQuestions: (env.CONNECT_TOOL_QUESTIONS ?? "").trim() === "1",
    webKeepers: keepers.length === 0 ? ["web-sessions"] : keepers,
  };
};

export const operatorLayer = (
  env: Readonly<Record<string, string | undefined>> = process.env
) => Layer.succeed(Operator, operatorFromEnv(env));
