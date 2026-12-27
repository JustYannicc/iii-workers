// A REST write through gitlab::api: which entry of the table it is, what is wrong with it, and what
// the person approving it reads. Pure.
import * as Predicate from "effect/Predicate";
import { quotedText } from "person-approval/line";

import { addressSaid, ELSEWHERE, TABLE } from "./api-table.ts";
import type { Effects, Entry, Kind } from "./api-table.ts";
import { isFields } from "./json.ts";
import type { Json } from "./json.ts";
import { isNamedGroup, isNamedProject, segmentsOf } from "./paths.ts";
import { ending, tells } from "./said.ts";
import { API } from "./service.ts";
import { quickActionIn } from "./texts.ts";
import { fieldName, fitted, listing, quoted, whole } from "./words.ts";

export interface ApiWrite {
  readonly account?: string | undefined;
  readonly body?: Json | undefined;
  readonly method: Entry["method"];
  readonly now?: Readonly<Record<string, string>> | undefined;
  readonly path: string;
}

/** An entry of the table, and what a call's path fills it with. */
export interface Matched {
  readonly entry: Entry;
  readonly params: Readonly<Record<string, string>>;
}

const PLACEHOLDER = /^\{(?<name>\w+)\}$/u;
const NUMBER = /^[1-9]\d*$/u;
/** Whether a placeholder stands for a number, which says nothing to a person. */
const isNumber = (name: string) => name === "iid" || name.endsWith("_id");

/** Whether a segment can fill a placeholder. */
const fills = (name: string, segment: string) => {
  if (isNumber(name)) {
    return NUMBER.test(segment);
  }
  // GitLab reads a label's name that is a number as its id, and drops an ending from a flag's.
  return name === "flag"
    ? !segment.includes(".")
    : name !== "label" || !/^\d+$/u.test(segment);
};

const filled = (
  template: string,
  segments: readonly string[]
): Readonly<Record<string, string>> | undefined => {
  const wanted = template.slice(1).split("/");
  if (wanted.length !== segments.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [at, part] of wanted.entries()) {
    const segment = segments[at] ?? "";
    const name = PLACEHOLDER.exec(part)?.groups?.name;
    if (name === undefined ? part !== segment : !fills(name, segment)) {
      return undefined;
    }
    if (name !== undefined) {
      params[name] = segment;
    }
  }
  return params;
};

export const matched = ({ method, path }: ApiWrite): Matched | undefined => {
  const segments = segmentsOf(path);
  for (const entry of TABLE) {
    const params =
      entry.method === method && segments !== undefined
        ? filled(entry.path, segments)
        : undefined;
    if (params !== undefined) {
      return { entry, params };
    }
  }
  return undefined;
};

export const NOT_CANONICAL =
  "write the path in its one form: /api/v4/ and each part as encodeURIComponent gives it (team%2Fengine), no . or .. or empty part, no line end";
const UNKNOWN =
  "this write is not one gitlab::api knows the effect of (its README lists them): a person does it in GitLab";

/** The function of the worker's own that does what stands at this path under a project. */
const elsewhere = (path: string) => {
  const rest = (segmentsOf(path) ?? []).slice(2).join("/");
  return ELSEWHERE.find(([pattern]) => pattern.test(rest))?.[1];
};

const fieldsOf = (body: Json | undefined) =>
  isFields(body) ? Object.entries(body) : [];

const RULE = /^(?:merge_requests\/\d+\/)?approval_rules\/\d+$/u;
/**
 * An approval rule changed without all who may approve by it: GitLab takes off whoever a change does not
 * name, but for groups the account cannot see, so one that only sets the number leaves a rule nobody can
 * meet, or everybody can.
 * https://docs.gitlab.com/api/merge_request_approvals/#update-an-approval-rule-for-a-project
 */
const emptiesRule = ({ body, method, path }: ApiWrite) => {
  const rest = (segmentsOf(path) ?? []).slice(2).join("/");
  if (method !== "PUT" || !RULE.test(rest)) {
    return;
  }
  const given = new Set(fieldsOf(body).map(([name]) => name));
  const missing = [
    given.has("user_ids") || given.has("usernames")
      ? []
      : ["user_ids or usernames"],
    given.has("group_ids") ? [] : ["group_ids"],
  ].flat();
  return missing.length === 0
    ? undefined
    : `this change of an approval rule leaves out ${missing.join(" and ")}, and GitLab takes the approvers off a rule that a change of it does not name, all but groups this account cannot see. gitlab::api changes no approval rule: a person does it in GitLab`;
};

/** Why a path is no entry: it is not in its one form, names nothing by name, or is not known. */
const wrongPath = (call: ApiWrite) => {
  const { method, path } = call;
  const segments = segmentsOf(path);
  if (segments === undefined) {
    return NOT_CANONICAL;
  }
  const [kind, id] = segments;
  if (id === undefined) {
    return kind === "projects" && method === "POST"
      ? "use gitlab::project::create or gitlab::project::create-in-group, which do this"
      : UNKNOWN;
  }
  const named = kind === "projects" ? isNamedProject(id) : isNamedGroup(id);
  if ((kind === "projects" || kind === "groups") && !named) {
    return `name the ${kind.slice(0, -1)} in the path by its full path with each / as %2F, such as team%2Fengine, never by its number: the person approving reads it`;
  }
  if (kind === "projects" && method === "PUT" && segments.length === 2) {
    return "use gitlab::project::edit for its name, description and topics, gitlab::project::change-address for its address, gitlab::project::change-merging for how it merges, gitlab::project::change-features for who can use what in it; the rest of a project's settings a person changes in GitLab";
  }
  if (kind === "projects" && method === "DELETE" && segments.length === 2) {
    return "use gitlab::project::delete, which does this and can be undone for some days";
  }
  const own = kind === "projects" ? elsewhere(path) : undefined;
  return own === undefined
    ? (emptiesRule(call) ?? UNKNOWN)
    : `use ${own}, which does this`;
};

/** What follows, one by one. */
const listed = (effect: Effects) =>
  Predicate.isString(effect) || "full" in effect ? [effect] : effect;

/** The function that changes the rest of what this path names, for a message. */
const orElse = ({
  params,
  path,
}: {
  readonly params: Matched["params"];
  readonly path: string;
}) => {
  const own = params.project === undefined ? undefined : elsewhere(path);
  return own === undefined ? "" : `; ${own} changes the rest`;
};

const wrongFields = (found: Matched, path: string, body: Json | undefined) => {
  const { entry, params } = found;
  if (body !== undefined && !isFields(body)) {
    return "its body is no JSON object";
  }
  const takes = Object.keys(entry.fields);
  const given = fieldsOf(body);
  for (const [name, value] of given) {
    const kind = Object.hasOwn(entry.fields, name)
      ? entry.fields[name]
      : undefined;
    if (kind === undefined) {
      return `it takes no field ${fieldName(name)} here, ${takes.length === 0 ? "and no other" : `only ${takes.join(", ")}`}${orElse({ params, path })}`;
    }
    if (!kind.is(value)) {
      return `its field ${name} takes ${kind.takes}`;
    }
  }
  const missing = entry.required.find(
    (name) => !given.some(([one]) => one === name)
  );
  if (missing !== undefined) {
    return `it needs the field ${missing}`;
  }
  // An edit of what stands at the path; a rebase takes a field, and needs none.
  return takes.length > 0 &&
    entry.method === "PUT" &&
    entry.before === entry.path &&
    given.length === 0
    ? `it changes nothing: give ${takes.join(", ")}`
    : undefined;
};

const wrongNames = (
  { entry }: Matched,
  now: Readonly<Record<string, string>>
) => {
  const missing = entry.named.find(({ thing }) => (now[thing] ?? "") === "");
  if (missing !== undefined) {
    const { by, thing } = missing;
    return `give now["${thing}"]: its ${by.join(" and ")} as GitLab has it now${by.length > 1 ? ", a blank between" : ""}, which the person reads when approving`;
  }
  const things = entry.named.map(({ thing }) => thing);
  return Object.keys(now).every((thing) => things.includes(thing))
    ? undefined
    : `now takes ${things.length === 0 ? "nothing" : `only ${things.join(" and ")}`} for this write`;
};

/** What GitLab reads people and commands out of, with the write or once a draft is published. */
const textsOf = (
  { entry }: Matched,
  { body, now = {} }: Pick<ApiWrite, "body" | "now">,
  when: readonly Kind["read"][] = ["later", "now"]
) => [
  ...fieldsOf(body)
    .filter(([name]) => {
      const read = entry.fields[name]?.read;
      return read !== undefined && when.includes(read);
    })
    .map(([, value]) => value)
    .filter((value) => Predicate.isString(value)),
  // Publishing a draft carries out what stands in it.
  ...entry.named
    .filter(({ read }) => read === true)
    .map(({ thing }) => now[thing] ?? ""),
];

/** What is wrong with a write that no approval helps, or undefined for one that may run. */
export const wrongWrite = (call: ApiWrite): string | undefined => {
  const { body, now = {}, path } = call;
  const found = matched(call);
  const { group, project } = found?.params ?? {};
  if (
    found === undefined ||
    !(project === undefined
      ? isNamedGroup(group ?? "")
      : isNamedProject(project))
  ) {
    return wrongPath(call);
  }
  return (
    wrongFields(found, path, body) ??
    wrongNames(found, now) ??
    textsOf(found, call)
      .map(quickActionIn)
      .find((why) => why !== undefined)
  );
};

const FILL = /\{(?<now>now:)?(?<name>[^}]+)\}/gu;

/** What an entry does, with everything it names filled in. */
const saysOf = (
  { entry, params }: Matched,
  now: ApiWrite["now"],
  most: number
) =>
  entry.says.replaceAll(FILL, (_, isNow: string | undefined, name: string) => {
    if (isNow !== undefined) {
      const called = now?.[name] ?? "";
      const one = entry.named.find(({ thing }) => thing === name);
      if (one?.isAddress === true) {
        return addressSaid(called, most);
      }
      if (one?.long !== true) {
        return whole(called);
      }
      return quoted(called, most, one.isText === true ? quotedText : whole);
    }
    if (name === "place") {
      return params.project ?? `group ${params.group ?? ""}`;
    }
    const value = params[name] ?? "";
    return isNumber(name) ? value : whole(value);
  });

/** What the person approving the write reads. */
export const writeLine = (call: ApiWrite) => {
  const found = matched(call);
  if (found === undefined) {
    return UNKNOWN;
  }
  const { defaults, fields, forced } = found.entry;
  const isForced = fieldsOf(call.body).some(
    ([name, value]) => name === forced?.field && value === true
  );
  const effect =
    forced !== undefined && isForced ? forced.effect : found.entry.effect;
  const mentioned = tells(...textsOf(found, call, ["now"]));
  return fitted((most, say) => {
    const given = listing(
      ...Object.entries({
        ...defaults,
        ...Object.fromEntries(fieldsOf(call.body)),
      }).map(
        ([name, value]) =>
          `${name.replaceAll("_", " ")} ${fields[name]?.shown(value, most) ?? ""}`
      )
    );
    return `${say({ brief: "", full: "GitLab: " })}${saysOf(found, call.now, most)}${given === "" ? "" : `: ${given}`}${ending(say, mentioned, ...listed(effect))}`;
  }, call.account);
};

/** A template of the table with its placeholders filled in, each as one segment of a path. */
export const pathOf = (
  template: string,
  { entry, params }: Matched,
  body: Json | undefined
) => {
  const given = Object.fromEntries(
    fieldsOf(body)
      .filter(([name]) => Object.hasOwn(entry.fields, name))
      .map(([name, value]) => [name, entry.fields[name]?.shown(value, 0)])
  );
  return `${API}${template.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) =>
    encodeURIComponent(params[name] ?? given[name] ?? "")
  )}`;
};

/** The names a path spells out, each with GitLab's field for it. */
const SPELLED = new Map([
  ["flag", ["name"]],
  ["label", ["name"]],
  ["slug", ["slug"]],
  ["tag", ["tag_name", "name"]],
]);

/** A name in a path, and where GitLab says what it has under it. */
export interface Spelled {
  /** The first of these its answer has is the name. */
  readonly by: readonly string[];
  readonly name: string;
  readonly path: string;
}

/**
 * The names a write's path spells out. GitLab may find something else under one than the person
 * reads: a page in other capitals, or whatever has the number a label's name begins with.
 */
export const spelledIn = ({ entry, params }: Matched): readonly Spelled[] =>
  Object.keys(params).flatMap((param) => {
    const by = SPELLED.get(param);
    const placeholder = `{${param}}`;
    const end = entry.path.indexOf(placeholder) + placeholder.length;
    return by === undefined
      ? []
      : [{ by, name: params[param] ?? "", path: entry.path.slice(0, end) }];
  });
