// Things two can share the name of: a board, a sprint, a filter, a dashboard, a gadget, a plan. The
// line has the id beside the name, or a Yes to one could be a Yes to the other. A long name may be
// cut there, where it can be seen; the id never is.
import { quoted, textAt, wholeId } from "atlassian";
import type { LineOf, Show } from "atlassian";

export const named = (name: string, id: string, most: number) =>
  `${quoted(name, most)} (id ${wholeId(id)})`;

/** The thing the call names under `key`, by the id in `field`. */
export const withId = <K extends string>(
  { most, name, text }: Pick<LineOf<K>, "most" | "name" | "text">,
  key: K,
  field: string
) => named(name(key), text(field), most);

/** The same for the id that stands in a field of its own. */
export const calledWithId =
  (label: string, key: string): Show =>
  (value, { most, name }) =>
    value === null
      ? `${label} none`
      : `${label} ${named(name(key), textAt({ value }, "value") ?? "", most)}`;
