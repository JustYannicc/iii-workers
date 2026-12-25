// Who sees a comment, and keeping that while its text changes. Jira's update takes the comment's
// restriction with the text, so the worker reads it first and sends it back as it was. That the
// person knows who sees it is `names.seenBy` (names/issues.ts), held to Jira's answer before.
import { given } from "connect/service";
import { Option, Schema } from "effect";

/** What Jira says about who sees a comment, both parts absent from one nobody restricted. */
export const visibilityFields = {
  // False on an internal note of Jira Service Management, which customers do not see.
  jsdPublic: Schema.optionalKey(Schema.Unknown),
  visibility: Schema.optionalKey(Schema.Unknown),
};
interface Seen {
  readonly jsdPublic?: unknown;
  readonly visibility?: unknown;
}

// The mark of an internal note, as Jira Service Management keeps it.
export const INTERNAL_NOTE = {
  key: "sd.public.comment",
  value: { internal: true },
};

const Name = Schema.optionalKey(Schema.NullOr(Schema.String));
const readRestriction = Schema.decodeUnknownOption(
  Schema.Struct({
    identifier: Name,
    type: Schema.Literals(["group", "role"]),
    value: Name,
  })
);

/** Whether only a role or a group sees it. */
export const isRestricted = ({ visibility }: Seen) =>
  visibility !== undefined && visibility !== null;

/** `visible_to` as an answer carries it: only where the comment is restricted. */
export const visibleTo = (comment: Seen): { readonly visible_to?: string } =>
  isRestricted(comment)
    ? {
        visible_to: readRestriction(comment.visibility).pipe(
          Option.flatMap(({ identifier, type, value }) => {
            const name = [value, identifier].find(
              (each) => (each ?? "") !== ""
            );
            return name === undefined || name === null
              ? Option.none()
              : Option.some(`${type} ${name}`);
          }),
          Option.getOrElse(
            () => "a role or group that Jira's answer does not name"
          )
        ),
      }
    : {};

/** What the update sends beside the text so that the same people see the comment afterwards. */
export const sameReaders = (comment: Seen) =>
  given({
    properties: comment.jsdPublic === false ? [INTERNAL_NOTE] : undefined,
    visibility: isRestricted(comment) ? comment.visibility : undefined,
  });
