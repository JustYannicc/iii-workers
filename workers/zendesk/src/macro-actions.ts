// What a macro does beyond what its outcome shows: Zendesk works out the ticket a macro would leave,
// and says nothing there of an action that is no change of the ticket, such as a side conversation.
// So each action is held against this list, from Zendesk's own:
// https://developer.zendesk.com/documentation/ticketing/reference-guides/actions-reference/
// Pure.
import { Schema } from "effect";

import { maybe } from "./raw.ts";
import { whole } from "./words.ts";

export const MacroAction = Schema.Struct({
  field: Schema.String,
  value: maybe(Schema.Json),
});
type Action = typeof MacroAction.Type;
/** The ticket as Zendesk says the macro would leave it. */
type Outcome = Readonly<Record<string, typeof Schema.Json.Type | undefined>>;

/** A macro's comment as the outcome gives it; `scoped_body` is its words for each channel. */
export const MacroComment = Schema.Struct({
  body: maybe(Schema.String),
  html_body: maybe(Schema.String),
  public: maybe(Schema.Boolean),
  scoped_body: maybe(Schema.Array(Schema.Array(Schema.String))),
  uploads: maybe(Schema.Array(Schema.Json)),
});
type Comment = typeof MacroComment.Type | null | undefined;

/** The actions this worker does, and where the outcome shows each: any one of these fields. */
const DONE = new Map<string, readonly string[]>([
  ["assignee_id", ["assignee_id"]],
  ["brand_id", ["brand_id"]],
  ["cc", ["email_cc_ids", "collaborator_ids"]],
  ["current_tags", ["tags"]],
  ["custom_status_id", ["custom_status_id"]],
  ["follower", ["follower_ids", "collaborator_ids"]],
  ["group_id", ["group_id"]],
  ["priority", ["priority"]],
  ["remove_tags", ["tags"]],
  ["set_tags", ["tags"]],
  ["status", ["status", "custom_status_id"]],
  ["subject", ["subject"]],
  ["ticket_form_id", ["ticket_form_id"]],
  ["type", ["type"]],
]);
const FIELD = /^custom_fields_\d+$/u;
const WORDS: ReadonlySet<string> = new Set([
  "comment_value",
  "comment_value_html",
]);
/** Who sees the comment: with no words there is none. */
const MODE = "comment_mode_is_public";
const EVERYWHERE = "channel:all";

const isTexts = Schema.is(Schema.Array(Schema.String));

const isDone = ({ field, value }: Action, then: Outcome, comment: Comment) => {
  if (field === MODE) {
    return true;
  }
  if (WORDS.has(field)) {
    // Words for one channel come as the channel and the words.
    const isForAll = !isTexts(value) || value[0] === EVERYWHERE;
    return isForAll && (comment ?? null) !== null;
  }
  const shownIn = FIELD.test(field)
    ? ["custom_fields", "fields"]
    : DONE.get(field);
  return shownIn?.some((key) => Object.hasOwn(then, key)) ?? false;
};

const kindOf = ({ field, value }: Action) => {
  const kind = field.replaceAll("_", " ");
  const [channel] = isTexts(value) ? value : [];
  return WORDS.has(field) && channel !== undefined && channel !== EVERYWHERE
    ? `${kind} for ${whole(channel)} only`
    : kind;
};

/** Each action the worker does not do, or that the outcome says nothing of, by its kind. */
export const actionsLeft = (
  actions: readonly Action[],
  then: Outcome,
  comment: Comment
) =>
  actions.flatMap((action) =>
    isDone(action, then, comment) ? [] : [kindOf(action)]
  );

const PARTS = [
  "body",
  "html_body",
  "public",
  "scoped_body",
  "uploads",
] as const;

/** The words of a macro's comment that would not be sent: another comment, or a channel's own. */
export const wordsLeft = (comment: Comment, second: Comment) => {
  const isSame = PARTS.every(
    (part) =>
      (second?.[part] ?? null) === null ||
      JSON.stringify(second?.[part]) === JSON.stringify(comment?.[part])
  );
  return [
    ...(isSame ? [] : ["a second comment"]),
    ...(comment?.scoped_body ?? [])
      .filter(
        ([, words]) => words !== comment?.body && words !== comment?.html_body
      )
      .map(([channel = ""]) => `other words for ${whole(channel)}`),
  ];
};
