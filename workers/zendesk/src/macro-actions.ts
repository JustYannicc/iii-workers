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
type Json = typeof Schema.Json.Type | undefined;
type Ticket = Readonly<Record<string, Json>>;
/** A ticket as it is, as Zendesk says the macro would leave it, and who the account is. */
interface Outcome {
  readonly me?: number | undefined;
  readonly after: Ticket;
  readonly before: Ticket;
}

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
const FIELD = /^custom_fields_(?<id>\d+)$/u;
const WORDS: ReadonlySet<string> = new Set([
  "comment_value",
  "comment_value_html",
]);
/** Who sees the comment: with no words there is none. */
const MODE = "comment_mode_is_public";
const EVERYWHERE = "channel:all";

const isTexts = Schema.is(Schema.Array(Schema.String));
const isIds = Schema.is(Schema.Array(Schema.Int));
const isValues = Schema.is(
  Schema.Array(Schema.Struct({ id: Schema.Int, value: Schema.Json }))
);
/** Whoever applies the macro. */
const ME = "current_user";
/** Zendesk works such a value out itself: what it comes to cannot be told from the action. */
const WORKED_OUT = /\{\{|\{%|^current_/u;

const isText = Schema.is(Schema.String);

/** A value as the macro and the ticket may each write it: 360 and "360", nothing and "". */
const written = (value: Json) => {
  if (value === undefined || value === null) {
    return "";
  }
  return isText(value) ? value : JSON.stringify(value);
};
const isSame = (one: Json, other: Json) => written(one) === written(other);

/** The change is one: the value differs from before, or is the one the action asks for already. */
const isMade = (value: Json, now: Json, then: Json) =>
  !isSame(now, then) ||
  isSame(value, then) ||
  (isTexts(then) && then.length === 1 && isSame(value, then[0])) ||
  WORKED_OUT.test(written(value));

const tagsIn = (value: Json) =>
  written(value)
    .toLowerCase()
    .split(/[\s,]+/u)
    .filter((tag) => tag !== "");

const fieldIn = (ticket: Ticket, id: number) => {
  const held = ticket.fields ?? ticket.custom_fields;
  return isValues(held) ? held.find((one) => one.id === id) : undefined;
};

/** Whether the outcome shows what the action does to this part of the ticket. */
const isShownIn = (
  { field, value }: Action,
  key: string,
  { after, before, me }: Outcome
) => {
  const there = after[key];
  if (key.endsWith("_ids")) {
    const id = value === ME ? me : Number(written(value));
    return isIds(there) && there.some((one) => one === id);
  }
  if (key === "tags") {
    const has = new Set(
      isTexts(there) ? there.map((tag) => tag.toLowerCase()) : []
    );
    return tagsIn(value).every(
      (tag) => has.has(tag) !== (field === "remove_tags")
    );
  }
  return (
    Object.hasOwn(after, key) &&
    isMade(value === ME ? me : value, before[key], there)
  );
};

const isDone = (action: Action, outcome: Outcome, comment: Comment) => {
  const { field, value } = action;
  if (field === MODE) {
    return true;
  }
  if (WORDS.has(field)) {
    // Words for one channel come as the channel and the words.
    const isForAll = !isTexts(value) || value[0] === EVERYWHERE;
    return isForAll && (comment ?? null) !== null;
  }
  const custom = FIELD.exec(field)?.groups?.id;
  if (custom !== undefined) {
    const there = fieldIn(outcome.after, Number(custom));
    return (
      there !== undefined &&
      isMade(value, fieldIn(outcome.before, Number(custom))?.value, there.value)
    );
  }
  const keys = DONE.get(field) ?? [];
  // Collaborators are both CCs and followers: they say who is one only where nothing else does.
  const people = keys.find(
    (key) => key.endsWith("_ids") && Object.hasOwn(outcome.after, key)
  );
  return (people === undefined ? keys : [people]).some((key) =>
    isShownIn(action, key, outcome)
  );
};

/** Whether what the macro does depends on who applies it. */
export const isAboutMe = (actions: readonly Action[]) =>
  actions.some(({ value }) => value === ME);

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
  outcome: Outcome,
  comment: Comment
) =>
  actions.flatMap((action) =>
    isDone(action, outcome, comment) ? [] : [kindOf(action)]
  );

const PARTS = [
  "body",
  "html_body",
  "public",
  "scoped_body",
  "uploads",
] as const;

/** The one comment of an answer that gives it twice: what one leaves out, the other has. */
export const commentIn = (comment: Comment, second: Comment): Comment => {
  const given = Object.entries(comment ?? {}).filter(
    ([, value]) => value !== null
  );
  return (comment ?? null) === null
    ? second
    : { ...second, ...Object.fromEntries(given) };
};

/** Where a tag leads or what it shows: the one thing in it that is no formatting. */
const LEADS = /\b(?:href|src)\s*=\s*(?:"[^"]*"|'[^']*')/giu;
/** Tags that stand between words, and those that stand in them; `<Ada>` is neither. */
const BLOCKS =
  /<\/?(?:blockquote|br|div|h[1-6]|hr|li|ol|p|pre|table|tbody|td|th|thead|tr|ul)\b[^>]*>/giu;
const INLINE =
  /<\/?(?:a|b|code|del|em|font|i|img|ins|s|small|span|strike|strong|sub|sup|u)\b[^>]*>/giu;

/** Words without what formats them: each channel may have them written its own way. */
const bare = (
  words: string | null | undefined,
  kept = (tag: string) => (tag.match(LEADS) ?? []).join("")
) =>
  (words ?? "")
    .replaceAll(BLOCKS, " ")
    .replaceAll(INLINE, kept)
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\s+/gu, " ")
    .trim();

/** Its letters and digits alone, since plain text marks links, lists and bold in its own way. */
const lettersOf = (words: string) =>
  bare(words, () => "")
    .replaceAll(/\]\([^)\s]*\)/gu, "")
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** The number plain text gives each entry of a list. */
const NUMBERS = /^\s*\d+\.\s/gmu;

/** A comment's plain text says what its formatted one does. */
const saysTheSame = (plain: string, html: string) =>
  lettersOf(html) ===
  lettersOf(/<ol\b/iu.test(html) ? plain.replaceAll(NUMBERS, "") : plain);

/** The words of a macro's comment that would not be sent: another comment, or a channel's own. */
export const wordsLeft = (comment: Comment, second: Comment) => {
  const isOne = PARTS.every(
    (part) =>
      (second?.[part] ?? null) === null ||
      (comment?.[part] ?? null) === null ||
      JSON.stringify(second?.[part]) === JSON.stringify(comment?.[part])
  );
  const {
    body,
    html_body: html,
    scoped_body: scoped,
  } = commentIn(comment, second) ?? {};
  const sent = new Set([bare(body), bare(html)]);
  return [
    ...(isOne ? [] : ["a second comment"]),
    ...((body ?? "") === "" ||
    (html ?? "") === "" ||
    saysTheSame(body ?? "", html ?? "")
      ? []
      : ["other words as plain text"]),
    ...(scoped ?? [])
      .filter(([, words]) => !sent.has(bare(words)))
      .map(([channel = ""]) => `other words for ${whole(channel)}`),
  ];
};
