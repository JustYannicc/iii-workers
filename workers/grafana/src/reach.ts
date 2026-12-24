import { Id } from "connect/service";
// The rest of what a person does in Grafana. Any HTTP endpoint, read or written, for everything
// the typed functions do not name. A dashboard or panel as Grafana draws it. And what Grafana's
// HTTP API does not offer: each stands under the name it will keep and fails with
// NeedsAnotherRoute, naming the route that will do it, so an agent sees the gap and its reason.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { grafana } from "./service.ts";
import { between } from "./settings.ts";

const { account, Failure } = grafana;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/** Something a person can do in Grafana that its HTTP API does not offer, and the route planned. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Grafana's HTTP API does not offer ${this.capability}; planned route: ${this.route}.`;
  }
}

/** iii's browser worker on Grafana's own pages. */
export const BROWSER =
  "iii's browser worker on Grafana's own pages, signed in as the account in the browser worker's profile";

// A URL reads %2e%2e as .. too.
const isDots = (part: string) => {
  const plain = part.replaceAll(/%2e/giu, ".");
  return plain === "." || plain === "..";
};

// A path of Grafana's HTTP API: /api/… or, from Grafana 12, /apis/…. No query string (that is
// `query`), no fragment, no way out of the API.
const ApiPath = Schema.String.check(
  Schema.isPattern(/^\/apis?\/[^?#\s]*$/u),
  Schema.makeFilter((path: string) =>
    path.split(/\/|%2f/iu).some(isDots) || path.includes("//")
      ? "a path may not have . or .. in it, nor an empty part"
      : undefined
  )
).annotate({
  description:
    "A path of Grafana's HTTP API, such as /api/folders or /api/datasources/proxy/uid/prom/api/v1/labels. Grafana's API reference lists them.",
});
/** A path as Grafana's router may read it: decoded, in lowercase. Each % by itself, broken or not. */
const plain = (path: string) =>
  path
    .replaceAll(/%[0-9a-f]{2}/giu, (byte) =>
      String.fromCodePoint(Number.parseInt(byte.slice(1), 16))
    )
    .toLowerCase();

// Requests that would hand a credential to the caller: a secret never reaches an agent or a
// function.
// Writes that answer with a new credential: a token or API key under /api or /apis, a
// migration's grafana.com token. Listing tokens is fine: Grafana lists them without their values.
const MINTS = [
  /\/(?:tokens?|keys)\/?$/u,
  /^\/api\/cloudmigration\//u,
  // Grafana ignores what follows a service account's tokens there.
  /^\/apis\/iam\.grafana\.app\/.*\/tokens(?:\/|$)/su,
];
// Reads and writes that hand over a credential, or delete through a link: invitations, whose
// codes join the org (grafana::invites::* handle them without showing a code), contact points
// decrypted, a snapshot's delete link.
const ALWAYS = [
  /^\/api\/org\/invites(?:\/|$)/u,
  /^\/api\/snapshots-delete\//u,
  /\/snapshots\/[^/]+\/deletekey\/?$/u,
];
const refusal = (
  path: string,
  query: Readonly<Record<string, string>> | undefined,
  writes: boolean
) =>
  [...ALWAYS, ...(writes ? MINTS : [])].some((pattern) =>
    pattern.test(plain(path))
  ) || Object.keys(query ?? {}).some((name) => name.toLowerCase() === "decrypt")
    ? "this would hand a credential to the caller, or delete through a link. grafana::invites::* manage invitations without their codes; tokens and decrypted secrets wait for connect to keep them in the secret store"
    : undefined;
const isApiPath = Schema.is(ApiPath);
/** Whether a read may go there: apiGet's own rule, for where a redirect leads. */
export const mayRead = (
  path: string,
  query: Readonly<Record<string, string>>
) => isApiPath(path) && refusal(path, query, false) === undefined;
const Query = Schema.Record(Schema.String, Schema.String);
const Answer = Schema.Struct({
  body: Schema.Unknown.annotate({
    description: "Grafana's answer as it sent it: parsed JSON, or text.",
  }),
});

export const apiGet = defineFunction({
  description:
    "Reads any endpoint of a Grafana's HTTP API with GET: folders, playlists, teams, users of the org, query history, library panels, a data source's own API through Grafana's proxy, and everything else the typed functions do not name. Grafana answers what the account's role may see. It needs approval: a GET through Grafana's data source and plugin proxies reaches other systems, and what it does there is theirs to say. Refuses the reads that would hand over a credential.",
  error: Failure,
  id: "grafana::api::get",
  input: Schema.Struct({
    account,
    path: ApiPath,
    query: optional(Query, 'Query parameters, such as {"limit":"10"}.'),
  }).check(Schema.makeFilter(({ path, query }) => refusal(path, query, false))),
  output: Answer,
});

export const apiSend = defineFunction({
  description:
    "Changes anything a Grafana's HTTP API can change: saves a dashboard's JSON, makes a folder, a contact point, a notification policy or a mute timing, adds a team member, imports a dashboard. A write: it acts as the account.",
  error: Failure,
  id: "grafana::api::send",
  input: Schema.Struct({
    account,
    body: optional(Schema.Unknown, "Sent as JSON."),
    method: Schema.Literals(["POST", "PUT", "PATCH", "DELETE"]),
    path: ApiPath,
    query: optional(Query, "Query parameters."),
  }).check(Schema.makeFilter(({ path, query }) => refusal(path, query, true))),
  output: Answer,
});

export const renderDashboard = defineFunction({
  description:
    "A dashboard, or one of its panels, as Grafana draws it: a PNG over a time range. Grafana is given 25 seconds to draw it. Needs Grafana's image renderer; without it, fails with NeedsAnotherRoute until the browser route is built.",
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  id: "grafana::dashboards::render",
  input: Schema.Struct({
    account,
    from: optional(
      Schema.String,
      "now-6h, or epoch milliseconds. The dashboard's own range unless given."
    ),
    height: optional(
      between(50, 4000),
      "Pixels; Grafana's default unless given. Ignored with whole."
    ),
    panel: optional(Schema.Int, "Only this panel."),
    theme: optional(
      Schema.Literals(["light", "dark"]),
      "Grafana's default unless given."
    ),
    to: optional(Schema.String, "now, or epoch milliseconds."),
    uid: Id.annotate({ description: "The dashboard's uid." }),
    whole: optional(
      Schema.Boolean,
      "The whole dashboard, however tall, rather than its top. Slow: draw one panel where that will do."
    ),
    width: optional(
      between(50, 4000),
      "Pixels; Grafana's default unless given."
    ),
  }),
  output: Schema.Struct({
    base64: Schema.String.annotate({ description: "The PNG, base64-encoded." }),
    content_type: Schema.String,
  }),
  readOnly: true,
});

/** The capability and route of each refusing function, by its id, for its handler. */
export const PLANNED = new Map<string, { capability: string; route: string }>();

const refusing = (spec: {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly route: string;
}) => {
  PLANNED.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    description: `${spec.does} Grafana's HTTP API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${spec.route}, is built.`,
    error: Schema.Union([Failure, NeedsAnotherRoute]),
    id: spec.id,
  };
};

export const listStacks = defineFunction({
  ...refusing({
    capability:
      "the Grafana Cloud account: its stacks, usage, billing and access policies",
    does: "Lists the Grafana Cloud stacks of the organisation the account's stack belongs to, with their usage.",
    id: "grafana::cloud::stacks::list",
    route:
      "the Grafana Cloud API at grafana.com, a connect service of its own signed in with a Cloud access policy token",
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ stacks: Schema.Array(Schema.Unknown) }),
  readOnly: true,
});

export const whoIsOnCall = defineFunction({
  ...refusing({
    capability: "OnCall schedules and who is on call",
    does: "Says who is on call now in Grafana OnCall, by schedule.",
    id: "grafana::oncall::now",
    route:
      "Grafana OnCall's own API, at an address of its own rather than the stack's, a connect service of its own",
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ schedules: Schema.Array(Schema.Unknown) }),
  readOnly: true,
});

export const askAssistant = defineFunction({
  ...refusing({
    capability: "Grafana Assistant, the AI chat in Grafana Cloud",
    does: "Asks Grafana Assistant a question and returns its answer.",
    id: "grafana::assistant::ask",
    route: BROWSER,
  }),
  input: Schema.Struct({ account, question: Schema.NonEmptyString }),
  output: Schema.Struct({ answer: Schema.String }),
});

export const listServerUsers = defineFunction({
  ...refusing({
    capability:
      "server administration: every user and organisation of the server, server settings and stats",
    does: "Lists every user of the Grafana server, across organisations.",
    id: "grafana::admin::users::list",
    route:
      "a Grafana server admin's own sign-in, sent as basic auth through connect as a second service; a service account can never be a server admin",
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ users: Schema.Array(Schema.Unknown) }),
  readOnly: true,
});

export const installPlugin = defineFunction({
  ...refusing({
    capability: "installing, updating or removing a plugin",
    does: "Installs a plugin from Grafana's catalog, or updates or removes one.",
    id: "grafana::plugins::install",
    route:
      "a Grafana server admin's sign-in on a Grafana run by its owner, or the Grafana Cloud API on Cloud; a service account can do neither",
  }),
  input: Schema.Struct({
    account,
    plugin: Schema.NonEmptyString.annotate({ description: "The plugin's id." }),
    version: optional(Schema.String, "The latest unless given."),
  }),
  output: Schema.Struct({ plugin: Schema.String }),
});

export const listChecks = defineFunction({
  ...refusing({
    capability: "Synthetic Monitoring checks and their results",
    does: "Lists the Synthetic Monitoring checks of the stack, with whether each passes.",
    id: "grafana::synthetics::checks::list",
    route:
      "Synthetic Monitoring's own API, with its own token, a connect service of its own",
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ checks: Schema.Array(Schema.Unknown) }),
  readOnly: true,
});

export const listLoadTests = defineFunction({
  ...refusing({
    capability: "k6 load tests and their runs",
    does: "Lists the k6 load tests of the stack and their latest runs.",
    id: "grafana::k6::tests::list",
    route: "the k6 Cloud API, with its own token, a connect service of its own",
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ tests: Schema.Array(Schema.Unknown) }),
  readOnly: true,
});
