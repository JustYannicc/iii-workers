// Things two can share the name of: a schedule, a policy, an integration, a team. The line has the
// id beside the name, or a Yes to one could be a Yes to the other. A long name may be cut there,
// where it can be seen; the id never goes.
import { quoted, shownId, textAt, whole } from "atlassian";
import type { LineOf, Show } from "atlassian";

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

/** Several of them, `names` in the order of `ids`. */
export const eachNamed = (
  ids: readonly string[],
  names: readonly string[],
  most: number
) => ids.map((id, at) => named(names[at] ?? "", id, most)).join(", ");
