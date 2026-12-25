// Things two can share the name of: a schedule, a policy, an integration, a team. The line has the
// id beside the name, or a Yes to one could be a Yes to the other. A long name may be cut there,
// where it can be seen; the id never goes.
import { quoted, shownId, textAt, textsAt, valueAt, whole } from "atlassian";
import type { LineOf, Show } from "atlassian";
import type { Schema } from "effect";

/** What a line calls what Atlassian has no name for; its id always stands beside it. */
export const NAMELESS = "(name unknown)";

/** Said of an override that was for every rotation, and now is for some. */
export const EVERY_OTHER = "every other rotation";

/** Said of a rule whose query other conditions take the place of. */
export const ADVANCED = "its advanced condition";

/** Below this much room for each text a line says the same in fewer words. */
export const ROOM = 24;

export const named = (name: string, id: string, most: number) =>
  `${quoted(name, most)} (id ${shownId(id)})`;

/** The thing the call names under `key`, by the id in `field`. */
export const withId = <K extends string>(
  { most, name, text }: Pick<LineOf<K>, "most" | "name" | "text">,
  key: K,
  field: string
) => named(name(key), text(field), most);

const NUMBERED = /^(?<number>#\d+|[A-Za-z][\w-]*-\d+) (?<title>.*)$/su;
/** `#17 Disk full` or `ITSM-88 Ada's laptop` as a name has it: the number whole, the title cut. */
export const numbered = (name: string, most: number) => {
  const { number, title } = NUMBERED.exec(name)?.groups ?? {};
  return number === undefined || title === undefined
    ? whole(name)
    : `${number} ${quoted(title, most)}`;
};

/** The same for the id that stands in a field of its own. */
export const calledWithId =
  (label: string, key: string): Show =>
  (value, { most, name }) =>
    value === null
      ? `${label} none`
      : `${label} ${named(name(key), textAt({ value }, "value") ?? "", most)}`;

const ID = / \(id \S+\)$/u;
const withoutId = (said: string) => said.replace(ID, "");

/**
 * What a call's new list leaves out of the one there is now, by the names it carries for that. In
 * a full line an id goes where the call has names `beside` them, unless another that goes or stands
 * there is called the same: then a name alone would not say which.
 */
export const noLonger = <K extends string>(
  { most, names }: Pick<LineOf<K | "dropped">, "most" | "names">,
  what: string,
  ...beside: readonly K[]
) => {
  const dropped = names("dropped");
  const others = beside.flatMap((key) => names(key));
  const said = dropped.map((each, place) => {
    const bare = withoutId(each);
    const isShared =
      dropped.some((one, at) => at !== place && withoutId(one) === bare) ||
      others.some((name) => bare === name || bare.endsWith(` ${name}`));
    return most >= ROOM ||
      beside.length === 0 ||
      isShared ||
      bare.endsWith(NAMELESS)
      ? each
      : bare;
  });
  return said.length === 0
    ? ""
    : `, no longer ${what} ${said.map((each) => (each === EVERY_OTHER ? each : whole(each))).join(", ")}`;
};

/** The call of a rule without the query it drops, which `insteadOf` says beside what takes its place. */
export const besideQuery = <K extends string>({
  most,
  names,
}: Pick<LineOf<K>, "most" | "names">) => ({
  most,
  names: (key: K) => names(key).filter((each) => each !== ADVANCED),
});

const CRITERIA = "body.criteria";
const EVERY = "match-all";
/** Whether what a call gives there can leave something out: conditions of some alerts, or hours. */
const isNarrow = (value: Schema.Json | undefined) =>
  (value ?? null) !== null && textAt(value, "type") !== EVERY;
/**
 * That conditions or hours a call gives take the place of those there are, and `others`: what that
 * means for whatever does not fit them. What those were is not in the line, only that they were a
 * query somebody wrote; the answer has them as `before`.
 */
export const insteadOf = (
  { given, most }: Pick<LineOf<string>, "given" | "most">,
  fields: Readonly<Record<string, string>>,
  others: string
) => {
  const isAdvanced = textsAt(given, "names", "dropped").includes(ADVANCED);
  const advanced = isAdvanced ? `, REPLACES ${ADVANCED}` : "";
  const replaced = Object.entries(fields).flatMap(([field, what]) =>
    valueAt(given, ...field.split(".")) === undefined ||
    (isAdvanced && field === CRITERIA)
      ? []
      : [what]
  );
  if (replaced.length === 0 && !isAdvanced) {
    return "";
  }
  const isShort = most < ROOM;
  const places = replaced.join(" and ");
  const plain = isShort
    ? `, new ${places}`
    : `, in place of any ${places} of now`;
  const isNarrower = Object.keys(fields).some((field) =>
    isNarrow(valueAt(given, ...field.split(".")))
  );
  return `${advanced}${replaced.length === 0 ? "" : plain}${isNarrower && !isShort ? `; ${others}` : ""}`;
};

/** Several of them, `names` in the order of `ids`. */
export const eachNamed = (
  ids: readonly string[],
  names: readonly string[],
  most: number
) => ids.map((id, at) => named(names[at] ?? "", id, most)).join(", ");
