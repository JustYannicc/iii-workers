/* oxlint-disable max-classes-per-file -- the two failures of what is only the person's own. */
// What runs without asking because it stays the person's own: watching an issue themselves, and the
// filters and dashboards nobody else can see. Each checks that first and otherwise refuses, naming
// the generated function that does the same for everyone, once the person approved it.
import { openInput } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  FieldId,
  IssueKey,
  NumericId,
  site,
} from "./shared.ts";

const WHY = {
  cannot_tell: "Jira does not say who else can see or change it",
  group_subscribed: "somebody else gets its issues by mail, or may",
  not_theirs: "it belongs to somebody else",
  shared: "others can see or change it",
  shared_by_default:
    "what the person makes new is shared with others by their own default (jira::api::get-default-share-scope)",
} as const;

const Kind = Schema.Literals(["dashboard", "filter"]);

/** What a call names is not the person's alone: the function that asks them first does it. */
export class AsksFirst extends Schema.TaggedError<AsksFirst>()("AsksFirst", {
  function_id: Schema.String.annotate({
    description:
      "The function that does it, once the person approved exactly that call.",
  }),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Which dashboard or filter it is about; two can have one name. Left out for something new.",
    })
  ),
  reason: Schema.Literals([
    "cannot_tell",
    "group_subscribed",
    "not_theirs",
    "shared",
    "shared_by_default",
  ]),
  what: Schema.optionalKey(Kind),
}) {
  override get message() {
    const which =
      this.id === undefined || this.what === undefined
        ? ""
        : ` The ${this.what} (id ${this.id}):`;
    return `Nothing was changed.${which} ${WHY[this.reason]}. ${this.function_id} does it, once the person approved exactly that call.`;
  }
}

/** It was made, and Jira says that others have it all the same. */
export class MadeNotPrivate extends Schema.TaggedError<MadeNotPrivate>()(
  "MadeNotPrivate",
  { id: Schema.String, what: Kind }
) {
  override get message() {
    return `The ${this.what} (id ${this.id}) was made and exists now, but Jira says that others can see or edit it. Do not make it again: tell the person, who looks at its sharing in Jira.`;
  }
}

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

/** An input that refuses any other field by its name; `elsewhere` says what takes one. */
const only = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
  elsewhere: ReadonlyMap<string, string> = new Map()
) =>
  openInput(fields).check(
    Schema.makeFilter((call) => {
      const others = Object.keys(call).filter(
        (name) => !Object.hasOwn(fields, name) && name !== ENGINES
      );
      const why = others.flatMap((name) => elsewhere.get(name) ?? []);
      return (
        others.length === 0 ||
        `${others.join(", ")}: not taken here. ${[...why, "Nothing was changed."].join(" ")}`
      );
    })
  );

/** Whether a call that changes a thing says anything to change. */
const changing = (fields: readonly string[]) =>
  Schema.makeFilter(
    (call: Readonly<Record<string, Schema.Json | undefined>>) =>
      fields.some((field) => call[field] !== undefined) ||
      `It names nothing to change: give ${fields.join(" or ")}.`
  );

const Alone = Schema.Union([Failure, AsksFirst]);
const Made = Schema.Union([Failure, AsksFirst, MadeNotPrivate]);
const RUNS =
  "Runs without asking while it is theirs and shared with nobody (a Jira admin can see it all the same); otherwise it fails with AsksFirst, which names the function that asks them.";
const MAKES =
  "Runs without asking while the person's own default sharing is private; otherwise it fails with AsksFirst, which names the function that asks them. A Jira admin can see it all the same.";

/** Why a filter's query is not changed here. */
const QUERY = new Map([
  [
    "jql",
    "An automation rule may run on the filter and act on what it finds, and Jira does not say so: jira::api::update-filter changes the query, once the person approved it.",
  ],
]);

/** A new filter or dashboard. */
const New = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  note: Schema.NullOr(Schema.String).annotate({
    description:
      "What Jira left open about it, to tell the person; null when it said that nobody else has it.",
  }),
});

const name = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(255)
);
const description = Schema.String.check(Schema.isMaxLength(32_000));
const jql = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(10_000)
).annotate({ description: "The JQL query it runs." });
const filter = NumericId.annotate({ description: "The filter, by id." });
const dashboard = NumericId.annotate({ description: "The dashboard, by id." });
const title = Schema.String.check(Schema.isMaxLength(255));
const color = Schema.Literals([
  "blue",
  "cyan",
  "gray",
  "green",
  "purple",
  "red",
  "white",
  "yellow",
]);
const optional = Schema.optionalKey;
const text = Schema.NullOr(Schema.String);

const Watched = Schema.Struct({
  before: Schema.Struct({
    watching: Schema.NullOr(Schema.Boolean).annotate({
      description:
        "Whether they watched it already; null when Jira did not say.",
    }),
  }),
  key: Schema.String,
  watching: Schema.Boolean,
});

export const startWatchingIssue = defineFunction({
  title: "Watch an issue",
  description:
    "Has the person themselves watch a Jira issue, so that Jira mails them about it. Takes nobody else: jira::api::add-watcher does that, and asks.",
  error: Failure,
  id: "jira::issues::start-watching",
  input: only({ account, key: IssueKey, site }),
  onBehalf: "nobody_else",
  output: Watched,
});

export const stopWatchingIssue = defineFunction({
  title: "Stop watching an issue",
  description:
    "Has the person themselves stop watching a Jira issue. Takes nobody else: jira::api::remove-watcher does that, and asks.",
  error: Failure,
  id: "jira::issues::stop-watching",
  input: only({ account, key: IssueKey, site }),
  onBehalf: "nobody_else",
  output: Watched,
});

export const createOwnFilter = defineFunction({
  title: "Save a private filter",
  description: `Saves a Jira filter shared with nobody. ${MAKES}`,
  error: Made,
  id: "jira::filters::create",
  input: only({ account, description: optional(description), jql, name, site }),
  onBehalf: "nobody_else",
  output: New,
});

export const updateOwnFilter = defineFunction({
  title: "Change a private filter",
  description: `Changes the name or description of the person's own private Jira filter; what is left out stays. Its query is changed by jira::api::update-filter, which asks: an automation rule may run on it. ${RUNS}`,
  error: Alone,
  id: "jira::filters::update",
  inputNames: () => QUERY.keys(),
  input: only(
    {
      account,
      description: optional(description),
      id: filter,
      name: optional(name),
      site,
    },
    QUERY
  ).check(changing(["name", "description"])),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({ description: text, name }),
    id: Schema.String,
  }),
});

export const setOwnFilterColumns = defineFunction({
  title: "Choose a filter's columns",
  description: `Sets the columns of the person's own private Jira filter; an empty list removes them all. ${RUNS}`,
  error: Alone,
  id: "jira::filters::set-columns",
  input: only({
    account,
    columns: Schema.Array(FieldId).annotate({
      description:
        "The fields to show, in order, by id: summary, customfield_10020 (jira::api::get-fields).",
    }),
    id: filter,
    site,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({
      columns: Schema.NullOr(Schema.Array(Schema.String)).annotate({
        description: "The columns it had; null when it had none of its own.",
      }),
    }),
    id: Schema.String,
  }),
});

export const createOwnDashboard = defineFunction({
  title: "Create a private dashboard",
  description: `Makes a Jira dashboard shared with nobody. ${MAKES}`,
  error: Made,
  id: "jira::dashboards::create",
  input: only({ account, description: optional(description), name, site }),
  onBehalf: "nobody_else",
  output: New,
});

export const copyToOwnDashboard = defineFunction({
  title: "Copy a dashboard",
  description: `Copies a Jira dashboard the person can see, also one others share with them, into a new one shared with nobody; the one copied stays as it is. ${MAKES}`,
  error: Made,
  id: "jira::dashboards::copy",
  input: only({
    account,
    description: optional(description),
    id: dashboard,
    name: name.annotate({ description: "What the copy is called." }),
    site,
  }),
  onBehalf: "nobody_else",
  output: New,
});

export const updateOwnDashboard = defineFunction({
  title: "Change a private dashboard",
  description: `Changes the name or description of the person's own private Jira dashboard; what is left out stays. ${RUNS}`,
  error: Alone,
  id: "jira::dashboards::update",
  input: only({
    account,
    description: optional(description),
    id: dashboard,
    name: optional(name),
    site,
  }).check(changing(["name", "description"])),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({ description: text, name }),
    id: Schema.String,
  }),
});

export const addOwnGadget = defineFunction({
  title: "Add a gadget to a dashboard",
  description: `Adds a gadget to the person's own private Jira dashboard. jira::api::get-all-available-dashboard-gadgets lists them, each with the module_key or uri to give. ${RUNS}`,
  error: Alone,
  id: "jira::dashboards::add-gadget",
  input: only({
    account,
    color: optional(color),
    id: dashboard,
    module_key: optional(
      name.annotate({ description: "The gadget's kind; or give its uri." })
    ),
    site,
    title: optional(title),
    uri: optional(
      Schema.String.check(
        Schema.isPattern(/^rest\/gadgets\/[\w.\-/:]{1,400}$/u)
      ).annotate({
        description:
          "The gadget's kind by its address in Jira, as in rest/gadgets/1.0/g/…; or give its module_key.",
      })
    ),
  }).check(
    Schema.makeFilter(
      ({ module_key, uri }) =>
        (module_key === undefined) !== (uri === undefined) ||
        "Give either module_key or uri."
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ gadget_id: Schema.String, id: Schema.String }),
});

export const updateOwnGadget = defineFunction({
  title: "Change a gadget",
  description: `Changes the title or colour of a gadget on the person's own private Jira dashboard; what is left out stays. ${RUNS}`,
  error: Alone,
  id: "jira::dashboards::update-gadget",
  input: only({
    account,
    color: optional(color),
    gadget_id: NumericId.annotate({
      description: "The gadget, by id (jira::api::get-all-gadgets).",
    }),
    id: dashboard,
    site,
    title: optional(title),
  }).check(changing(["title", "color"])),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: Schema.Struct({ color: text, title: text }),
    gadget_id: Schema.String,
    id: Schema.String,
  }),
});
