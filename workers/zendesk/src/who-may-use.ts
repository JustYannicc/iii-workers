// Who may use a view or a macro, which goes along with a change of its name: Zendesk calls it its
// restriction. Pure.
import { Schema } from "effect";

type Json = typeof Schema.Json.Type;

const Id = Schema.Union([Schema.Int, Schema.NonEmptyString]);
const Some = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Id)),
  ids: Schema.optionalKey(Schema.NullOr(Schema.Array(Id))),
  type: Schema.NonEmptyString,
});
const isSome = Schema.is(Some);

/** Whom a restriction names, in one form, or everybody for null. Undefined for anything else. */
export const whomIn = (restriction: Json | undefined) => {
  if (restriction === null) {
    return "everybody";
  }
  if (!isSome(restriction)) {
    return;
  }
  const { id = null, ids, type } = restriction;
  // Zendesk goes by `ids` where there are any.
  const all: readonly (typeof Id.Type | null)[] =
    (ids ?? []).length > 0 ? (ids ?? []) : [id];
  return all.includes(null)
    ? undefined
    : JSON.stringify([type, all.map(String).toSorted()]);
};

/** Whether it is as before once the change is made. */
export const afterwards = (
  before: Json | undefined,
  after: Json | undefined
) => {
  const then = whomIn(after);
  if (then === undefined || whomIn(before) === undefined) {
    return "not_said";
  }
  return then === whomIn(before) ? "as_before" : "changed";
};

export const WhomAfter = Schema.Literals(["as_before", "changed", "not_said"]);

/** A view or a macro is not changed, for who may use it. */
export class WhoMayUseIt extends Schema.TaggedError<WhoMayUseIt>()(
  "WhoMayUseIt",
  {
    reason: Schema.Literals(["not_said", "refused"]).annotate({
      description:
        "Nothing was changed either way. not_said: Zendesk does not say who may use the view or the macro, which is sent again with a change. refused: Zendesk refused the change with status; that the group or the person who may use it is gone may be why, and so may a title or another field it will not take.",
    }),
    status: Schema.optionalKey(
      Schema.Int.annotate({
        description: "For refused: the HTTP status Zendesk answered.",
      })
    ),
  }
) {
  override get message() {
    return this.reason === "not_said"
      ? "Nothing was changed: Zendesk does not say who may use this, which is sent again with a change. A person changes it in Zendesk."
      : `Zendesk refused the change (HTTP ${this.status ?? "unknown"}), and nothing was changed. Who may use this is sent again with a change, and that the group or the person is gone may be why. A person then sets who may use it in Zendesk first.`;
  }
}
