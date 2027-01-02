import { blanked as fileBlanked, Id } from "connect/service";
// The rest of what a person does in Grafana. Any HTTP endpoint, read or written, for everything
// the typed functions do not name. A dashboard or panel as Grafana draws it. And what Grafana's
// HTTP API does not offer: each stands under the name it will keep and fails with
// NeedsAnotherRoute, naming the route that will do it, so an agent sees the gap and its reason.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";

import {
  climbs,
  datasourceIn,
  decoded,
  isEitherWay,
  isOwnRead,
} from "./api-reads.ts";
import { writeLine, wrongWrite } from "./api-writes.ts";
import { AskFailure, asking, refused } from "./asking.ts";
import { knownAt } from "./known-answers.ts";
import { heldBy, heldByPath, lineHolding } from "./query-words.ts";
import { grafana } from "./service.ts";
import { between } from "./settings.ts";
import { blanked } from "./shapes.ts";
import {
  fitted,
  idBeside,
  lengthOf,
  quoted,
  SHOWN,
  startIfLonger,
  whole,
  wholeAddress,
} from "./words.ts";
import type { IdShown } from "./words.ts";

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
// `query`), no fragment, no way out of the API. None of Grafana's is near as long as LONGEST, and one
// that decodes to another path again and again takes the square of its length to read.
const LONGEST = 2000;
const ApiPath = Schema.String.check(
  Schema.isMaxLength(LONGEST),
  Schema.isPattern(/^\/apis?\/[^?#\s]*$/u),
  Schema.makeFilter((path: string) =>
    path.split(/\/|%2f/iu).some(isDots) || path.includes("//")
      ? "a path may not have . or .. in it, nor an empty part"
      : undefined
  )
).annotate({
  description:
    "A path of Grafana's HTTP API, such as /api/folders or /api/datasources/uid/prom/resources/api/v1/labels. Grafana's API reference lists them.",
});
// Refused whatever the person says: what is a person's to see in Grafana, or deletes through a link.
// grafana::invites::* handle invitations without showing a code.
const ALWAYS = [
  /^\/api\/(?:admin\/users\/[^/]+|user)\/auth-tokens(?:\/|$)/u,
  /^\/api\/dashboard\/snapshots(?:\/|$)/u,
  /^\/api\/dashboards\/(?:.+\/)?public-(?:config|dashboards)(?:\/|$)/su,
  /^\/api\/frontend(?:\/|$)/u,
  /^\/api\/licensing\/token(?:\/|$)/u,
  /^\/api\/org\/invites(?:\/|$)/u,
  /^\/api\/snapshots-delete\//u,
  /^\/api\/v1\/ngalert\/admin_config(?:\/|$)/u,
  /^\/apis\/(?:dashboardsnapshot|publicdashboard)s?\./u,
  /^\/apis\/.*\/(?:deletekey|publicdashboards?|(?:dashboard)?snapshots?)(?:\/|$)/su,
  /^\/(?:.*\/)?snapshots\/.+\/deletekey(?:\/|$)/su,
];
/** Contact points as they are kept: grafana::contact-points::list answers them. */
const CONTACT_POINTS = [
  /^\/api\/alert-notifications(?:\/|$)/u,
  /^\/api\/alertmanager\/[^/]+\/(?:api\/v2\/status|config)(?:\/|$)/u,
  /^\/api\/v1\/(?:notifications\/receivers|provisioning\/contact-points)(?:\/|$)/u,
  /^\/apis\/notifications\.alerting\..*\/receivers(?:\/|$)/su,
];
/** A path decoded for as long as that changes it: what it is handed on to may decode it again. */
const plainly = (path: string) => {
  let plain = decoded(path);
  for (
    let next = decoded(plain);
    next !== "" && next !== plain;
    next = decoded(plain)
  ) {
    plain = next;
  }
  return plain;
};

const refusal = (
  path: string,
  query: Readonly<Record<string, string>> | undefined
) => {
  const plain = plainly(path);
  const isOneOf = (patterns: readonly RegExp[]) =>
    patterns.some((pattern) => pattern.test(plain));
  if (isOneOf(CONTACT_POINTS)) {
    return "contact points are read with grafana::contact-points::list, on an account of the Grafana that has them";
  }
  return isOneOf(ALWAYS) ||
    Object.keys(query ?? {}).some((name) => name.toLowerCase() === "decrypt")
    ? "this would hand a credential to the caller, or delete through a link. grafana::invites::* manage invitations without their codes; the rest a person reads in Grafana"
    : undefined;
};
/** An export is a text unless it is asked for as JSON, and a text has no fields to blank. */
const isTextExport = (
  path: string,
  query: Readonly<Record<string, string>> | undefined
) =>
  /\/export(?:\/rules)?\/*$/u.test(decoded(path)) && query?.format !== "json";
const Query = Schema.Record(Schema.String, Schema.String);
const Answer = Schema.Struct({
  blanked,
  body: Schema.Unknown.annotate({
    description:
      "Grafana's answer, parsed, with [blank] in the place of what is secret in it.",
  }),
});

const Reading = Schema.Struct({
  account,
  path: ApiPath,
  query: optional(Query, 'Query parameters, such as {"limit":"10"}.'),
});
const THROUGH = "grafana::api::get-through";

const UNKNOWN =
  "what this path answers is not known here and could be a credential, so nothing reads it, approved or not: a person does, in Grafana. grafana::datasources::run queries a data source";
/** Why grafana::api::get does not read a path, or undefined for one it reads. */
const wrongRead = ({ path, query }: Omit<typeof Reading.Type, "account">) => {
  const why = refusal(path, query);
  if (why !== undefined) {
    return why;
  }
  if (!isOwnRead(path)) {
    return knownAt(path) === undefined
      ? UNKNOWN
      : `another system has a part in this answer: use ${THROUGH}, which asks the person first`;
  }
  return isTextExport(path, query)
    ? 'an export is read as JSON: give query {"format":"json"}'
    : undefined;
};
const isApiPath = Schema.is(ApiPath);
/** Whether grafana::api::get may go there: its own rule, for where a redirect leads. */
export const mayRead = (to: Parameters<typeof wrongRead>[0]) =>
  isApiPath(to.path) && wrongRead(to) === undefined;

export const apiGet = defineFunction({
  title: "Read anything else in Grafana",
  description: `Reads what a Grafana itself keeps, by a path of its HTTP API: folders, playlists, teams, users of the org, query history, library panels, a dashboard's JSON and versions, alert rules and policies, silences. Grafana answers what the account's role may see. Changes nothing. A path whose answer is a data source's, a plugin's or grafana.com's, or is not known here, refuses: ${THROUGH} reads the few of those whose answer is known. What is secret in an answer is [blank]; the reads that would hand over a credential refuse.`,
  error: Failure,
  id: "grafana::api::get",
  input: Reading.check(Schema.makeFilter(wrongRead)),
  output: Answer,
  readOnly: true,
});

const UID = /^[A-Za-z0-9_-]{1,40}$/u;
const Through = Schema.Struct({
  ...Reading.fields,
  datasourceName: optional(
    Schema.NonEmptyString,
    "What the data source the path goes through is called, from grafana::datasources::list; needed when it goes through one. The person reads it when approving, and nothing is sent when Grafana calls it otherwise."
  ),
});

/** Where a GET goes: a path at a data source without what names the data source. */
const AT_DATASOURCE = /^\/api\/datasources\/uid\/[^/]+\/(?<rest>.+)$/u;
/** In a parameter as shown, what would pass for the end of it. */
const inAddress = (text: string) =>
  text.replaceAll(/[%&#]/gu, (one) => encodeURIComponent(one));

/** An address in one pair of quotes, its parameters behind it, each cut where it is too long. */
const addressOf = (
  path: string,
  given: readonly (readonly [key: string, value: string])[],
  most: number
) => {
  if (given.length === 0) {
    return wholeAddress(path);
  }
  const isCut = given.some(([, value]) => value.length > most);
  const length = given.reduce(
    (sum, [key, value]) => sum + key.length + value.length + 2,
    path.length
  );
  // A name is whole: with a longer one no line fits.
  const shown = given.map(
    ([key, value]) =>
      `${inAddress(key.slice(0, SHOWN + 1)).replaceAll("=", "%3D")}=${inAddress(startIfLonger(value, most))}`
  );
  return `${wholeAddress(`${path}?${shown.join("&")}`)}${isCut ? lengthOf(length) : ""}`;
};

const throughLine = (input: typeof Through.Type) => {
  const { account: as, datasourceName, path, query = {} } = input;
  // Each is a character at least: with more of them no line fits.
  const given = Object.entries(query).slice(0, SHOWN);
  const plain = plainly(path);
  const { rest } = AT_DATASOURCE.exec(path)?.groups ?? {};
  const uid = datasourceIn(path);
  const name = datasourceName === undefined ? "" : whole(datasourceName);
  const through = (id: IdShown) => {
    if (datasourceName === undefined) {
      return "from Grafana";
    }
    return `through Grafana's ${name}${uid === undefined ? "" : idBeside(uid, id)}`;
  };
  return lineHolding(
    [
      ...heldByPath(AT_DATASOURCE.exec(plain)?.groups?.rest ?? plain),
      ...heldBy(given.map(([, value]) => value)),
      ...given
        .flat()
        .flatMap((text) => (/^\w+$/u.test(text) ? heldByPath(text) : [])),
    ],
    as,
    (most, id) =>
      `Fetch ${addressOf(datasourceName === undefined ? path : (rest ?? path), given, most)} ${through(id)}. It only reads`
  );
};

const wrongThrough = (input: typeof Through.Type) => {
  const { datasourceName, path, query } = input;
  if (decoded(path) === "") {
    return "a % in the path has to be followed by two hex digits";
  }
  if (climbs(path)) {
    return "a path may not have an empty part, . or .. in it, encoded or not";
  }
  if (isEitherWay(path)) {
    return "a data source named by digits alone may be a uid or a number here, so nobody can tell which one is meant";
  }
  const why = refusal(path, query);
  if (why !== undefined) {
    return why;
  }
  if (knownAt(path) === undefined) {
    return isOwnRead(path)
      ? "grafana::api::get reads this without asking"
      : UNKNOWN;
  }
  const id = datasourceIn(path);
  const other = datasourceIn(decoded(path));
  if (other !== id?.toLowerCase() || (id !== undefined && !UID.test(id))) {
    return "write the path plainly up to the data source's uid, with nothing encoded";
  }
  if ((id === undefined) === (datasourceName === undefined)) {
    return;
  }
  return id === undefined
    ? "it goes through no data source: leave datasourceName out"
    : "give datasourceName: what the data source is called";
};

export const { contract: apiGetThrough, describe: describeApiGetThrough } =
  asking({
    title: "Read through a data source",
    description:
      "Reads one of the few answers another system has a part in and whose fields are known, once the person approved it: whether a data source works, the labels, series and metrics of a Prometheus or Loki one, the rules, alerts and silences of a ruler or an Alertmanager outside Grafana, a data source's permissions and cache, the external Alertmanagers, and SLOs. The README lists the paths. Only known fields come back; any other path refuses, approved or not. One with a text over 256 characters runs only where the person was shown the whole call (not_shown_in_full otherwise).",
    error: AskFailure,
    id: THROUGH,
    input: Through,
    line: throughLine,
    output: Answer,
    wrong: wrongThrough,
  });

export const { contract: apiSend, describe: describeApiSend } = asking({
  title: "Change anything else in Grafana",
  description:
    "Sends one write to a Grafana's HTTP API that no other function covers: folders, deleting or restoring a dashboard, annotations, library panels, playlists, the organisation's preferences, pausing or deleting an alert rule, contact points that mail, mute timings. Only the writes its README lists go out, since a person can only agree to an effect somebody knows; any other fails, saying what to do instead.",
  error: AskFailure,
  id: "grafana::api::send",
  input: Schema.Struct({
    account,
    fields: optional(
      Schema.Record(Schema.String, Schema.Json),
      "The write's fields as the README names them; one it does not take is refused by name."
    ),
    method: Schema.Literals(["POST", "PUT", "PATCH", "DELETE"]),
    now: optional(
      Schema.Record(Schema.String, Schema.String),
      'What each id stands for, as Grafana has it now, such as {"folder": "Platform"}, and the whole old list, as a JSON text such as ["deploy"], where the list of a field takes its place. A call without it is told what to give. The person reads it when approving, and nothing changes when it is another.'
    ),
    path: ApiPath,
  }),
  line: writeLine,
  output: Schema.Struct({
    ...Answer.fields,
    before: optional(
      Schema.Unknown,
      "What was changed or deleted, as Grafana had it just before."
    ),
  }),
  wrong: wrongWrite,
});

export const renderDashboard = defineFunction({
  title: "Draw a dashboard (not offered)",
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
    blanked: fileBlanked,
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

/** One that would act: it would ask the person first. */
const acting = (
  spec: Parameters<typeof refusing>[0] & { readonly title: string }
) => ({
  ...refusing(spec),
  title: spec.title,
  error: Schema.Union([Failure, NeedsAnotherRoute, NeedsPersonApproval]),
  refuses: `Grafana's HTTP API does not offer ${spec.capability}.`,
});

export const listStacks = defineFunction({
  title: "List Grafana Cloud stacks (not offered)",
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
  title: "See who is on call (not offered)",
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

export const { contract: askAssistant, describe: describeAskAssistant } =
  refused({
    ...acting({
      title: "Ask Grafana Assistant (not offered)",
      capability: "Grafana Assistant, the AI chat in Grafana Cloud",
      does: "Asks Grafana Assistant a question and returns its answer.",
      id: "grafana::assistant::ask",
      route: BROWSER,
    }),
    input: Schema.Struct({ account, question: Schema.NonEmptyString }),
    line: ({ account: as, question }) =>
      fitted(
        (most) =>
          `Ask Grafana Assistant ${quoted(question, most)}: Grafana Cloud can charge for each person who uses it in a month, and for what it reads and writes`,
        as
      ),
    onBehalf: "spends",
    output: Schema.Struct({ answer: Schema.String }),
  });

export const listServerUsers = defineFunction({
  title: "List the server's users (not offered)",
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

export const { contract: installPlugin, describe: describeInstallPlugin } =
  refused({
    ...acting({
      title: "Install a plugin (not offered)",
      capability: "installing, updating or removing a plugin",
      does: "Installs a plugin from Grafana's catalog, or updates or removes one.",
      id: "grafana::plugins::install",
      route:
        "a Grafana server admin's sign-in on a Grafana run by its owner, or the Grafana Cloud API on Cloud; a service account can do neither",
    }),
    input: Schema.Struct({
      account,
      plugin: Schema.NonEmptyString.annotate({
        description: "The plugin's id.",
      }),
      version: optional(Schema.String, "The latest unless given."),
    }),
    line: ({ account: as, plugin, version }) =>
      fitted(
        () =>
          `Install, update or remove the Grafana plugin ${whole(plugin)}, version ${version === undefined ? "the latest" : whole(version)}: its code runs on the server for EVERYONE`,
        as
      ),
    onBehalf: "administers",
    output: Schema.Struct({ plugin: Schema.String }),
  });

export const listChecks = defineFunction({
  title: "List uptime checks (not offered)",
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
  title: "List load tests (not offered)",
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
