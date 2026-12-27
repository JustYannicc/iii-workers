// How Jira's other shapes show in the line a person reads: a webhook, a bulk move, an upload, or
// what a plan draws on. Each answers undefined for what it cannot say in words, and the call is
// then refused.
import { createHash } from "node:crypto";

import { listAt, quoted, textAt, valueAt, whole, wholeId } from "atlassian";
import type { Given, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { after, eachOf, hasOnly, isRecord } from "./parts.ts";

/** A list of texts of a webhook, as `label` them; nothing to say when it is left out. */
const listOf = (hook: Schema.JsonObject, name: string, label: string) => {
  const { [name]: held } = hook;
  return held === undefined
    ? ""
    : after(
        label,
        eachOf(held, (each) => {
          const said = textAt({ each }, "each");
          return said === undefined ? undefined : whole(said);
        })?.join(" ")
      );
};

const hookSaid = (hook: Schema.Json) => {
  const HOOK = [
    "events",
    "fieldIdsFilter",
    "issuePropertyKeysFilter",
    "jqlFilter",
  ];
  if (!isRecord(hook) || !hasOnly(hook, HOOK)) {
    return;
  }
  const events = listOf(hook, "events", "");
  const fields = listOf(hook, "fieldIdsFilter", " of the fields ");
  const properties = listOf(
    hook,
    "issuePropertyKeysFilter",
    " of the properties "
  );
  const jql = textAt(hook, "jqlFilter");
  return events === undefined ||
    fields === undefined ||
    properties === undefined ||
    jql === undefined
    ? undefined
    : `${events} of ${whole(jql)}${fields}${properties}`;
};

/** Webhooks: which events of which issues go out. */
export const hooks: Show = (value) => eachOf(value, hookSaid)?.join("; ");

/** What a bulk move leaves to Jira where something does not fit, and what each means when it does not. */
const INFERS = [
  ["inferClassificationDefaults", "no default classification"],
  ["inferFieldDefaults", "no default for fields"],
  ["inferStatusDefaults", "no default status"],
] as const;
/** Whether an issue's subtasks go with it. */
const SUBTASKS = "inferSubtaskTypeDefault";

/** The one target of a bulk move: `PROJ,10001` or `PROJ,10001,PROJ-1`, and what goes there. */
export const moveOf = (given: Given) => {
  const mapping = valueAt(given, "body", "targetToSourcesMapping");
  const [only, ...more] = isRecord(mapping) ? Object.entries(mapping) : [];
  if (only === undefined || more.length > 0 || !isRecord(only[1])) {
    return;
  }
  const [target, sources] = only;
  const [project = "", type = "", parent, ...rest] = target.split(",");
  return rest.length > 0 || project === "" || type === ""
    ? undefined
    : {
        issues: listAt(sources, "issueIdsOrKeys").flatMap((issue) =>
          Predicate.isString(issue) ? [issue] : []
        ),
        parent,
        project,
        sources,
        type,
      };
};

export const moves: Show = (_value, { given, name, names }) => {
  const move = moveOf(given);
  if (
    move === undefined ||
    !hasOnly(move.sources, [
      "issueIdsOrKeys",
      SUBTASKS,
      ...INFERS.map(([key]) => key),
    ]) ||
    ![SUBTASKS, ...INFERS.map(([key]) => key)].every((key) =>
      Predicate.isBoolean(move.sources[key])
    )
  ) {
    return;
  }
  const without = INFERS.flatMap(([key, no]) =>
    move.sources[key] === false ? [no] : []
  );
  const titles = names("issues");
  const what = move.issues
    .map((issue, at) => `${wholeId(issue)} ${whole(titles[at] ?? "")}`)
    .join(", ");
  const under =
    move.parent === undefined
      ? ""
      : ` under ${move.parent} ${whole(name("parent"))}`;
  const fitting = ["Jira's defaults for what does not fit", ...without];
  const below = move.sources[SUBTASKS] === true ? "with" : "WITHOUT";
  return `${what}, ${below} their subtasks, to the project ${whole(name("project"))} as ${whole(name("type"))}${under}, with ${fitting.join(", ")}`;
};

/** Enough of a file's fingerprint to tell it from another of the same name and size. */
const MARK_OF_A_FILE = 12;

const fileSaid = (file: Schema.Json) => {
  const name = textAt(file, "name");
  const base64 = textAt(file, "base64");
  const type = textAt(file, "content_type");
  if (
    !isRecord(file) ||
    !hasOnly(file, ["base64", "content_type", "name"]) ||
    name === undefined ||
    base64 === undefined ||
    type === undefined
  ) {
    return;
  }
  const mark = createHash("sha256").update(base64).digest("hex");
  return `${whole(name)} (${whole(type)}, ${Buffer.byteLength(base64, "base64")} bytes, content ${mark.slice(0, MARK_OF_A_FILE)})`;
};

/** The files of an upload: name, type, size, and a mark of what is in them, which no line can say. */
export const files: Show = (value) => eachOf(value, fileSaid)?.join(", ");

/** What a plan draws on, by name. */
export const sources: Show = (value, { most, names }) =>
  after(
    "from ",
    eachOf(value, (source, at) => {
      const { [at]: called } = names("sources");
      return isRecord(source) &&
        hasOnly(source, ["type", "value"]) &&
        called !== undefined
        ? `the ${textAt(source, "type") ?? ""} ${quoted(called, most)} (id ${wholeId(textAt(source, "value") ?? "")})`
        : undefined;
    })?.join(", ")
  );
