// Who may read a comment or a logged time: everyone who sees the issue, or a role or a group only.
// Jira is said to take a change without a visibility as one for everyone, so a change has to carry
// the one there is, and the person reads both.
import { textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Schema } from "effect";

export const Visibility = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      identifier: Schema.optionalKey(Schema.NullOr(Schema.String)),
      type: Schema.optionalKey(Schema.NullOr(Schema.String)),
      value: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  )
);

export const EVERYONE = "everyone who sees the issue";

const called = (type: string | undefined, value: string | undefined) =>
  type === undefined || value === undefined || value === ""
    ? undefined
    : `the ${type} ${value}`;

/** Who may read it now, in words; undefined when Jira restricts it and does not say to whom. */
export const readBy = (visibility: typeof Visibility.Type | undefined) =>
  (visibility ?? undefined) === undefined
    ? EVERYONE
    : called(visibility?.type ?? undefined, visibility?.value ?? undefined);

/** Why the visibility at `path` is refused: half of one says nothing Jira would keep to. */
export const halfVisible =
  (path = "body.visibility") =>
  (given: Given): string | undefined => {
    const steps = path.split(".");
    return valueAt(given, ...steps) !== undefined &&
      called(
        textAt(given, ...steps, "type"),
        textAt(given, ...steps, "value")
      ) === undefined
      ? `${path} needs both its type, role or group, and its value`
      : undefined;
  };

/** The same for a change, which would open to everyone what `names.seenBy` says is restricted. */
export const opensUp = (given: Given): string | undefined => {
  const now = textAt(given, "names", "seenBy");
  return (
    halfVisible()(given) ??
    (valueAt(given, "body", "visibility") === undefined &&
    now !== undefined &&
    now !== EVERYONE
      ? "body.visibility has to say who may read it from now on, as it is or another: without it, it could open to everyone"
      : undefined)
  );
};
