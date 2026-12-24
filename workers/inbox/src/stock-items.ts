import type { Item } from "./contracts.ts";
import { isOutside } from "./decide/gate.ts";
import { nameGiven, said } from "./decide/shown.ts";
import type {
  AskEntry,
  NeedYouItem,
  PendingRecord,
} from "./stock-contracts.ts";

const itemBase = (source: NeedYouItem) => ({
  id: source.id,
  asker: source.subagent?.name ?? source.title ?? source.harness,
  raisedAt: source.since_ms,
  sessionId: source.session_id,
});

export const externalItem = (source: NeedYouItem): Item =>
  isOutside(source)
    ? {
        ...itemBase(source),
        // The harness's own words for it could hold a name whoever asks chose.
        asker: "Another program, with a key",
        body: "A call from outside iii's own agent waits. Its details could not be read just now.",
        kind: "external",
        outsideChat: true,
        prompts: [],
        status: "open",
        title: "A held call",
      }
    : {
        ...itemBase(source),
        asker: source.subagent?.name ?? source.harness,
        kind: "external",
        title: source.title ?? source.summary,
        body: source.summary,
        prompts: [],
        status: "open",
      };

export const approvalItem = (
  source: NeedYouItem,
  pending: PendingRecord
): Item => {
  const { namespace, function_id, arguments_excerpt, pending_at } = pending;
  const callLabel =
    namespace !== undefined && namespace.length > 0
      ? `${namespace}/${function_id}`
      : function_id;
  const target = namespace === undefined ? {} : { namespace };
  const args = JSON.stringify(arguments_excerpt, null, 2) ?? "{}";
  if (isOutside(pending)) {
    const { asked_by: name, held_by: through } = pending;
    return {
      ...itemBase(source),
      // The harness's own words for it could hold a name whoever asks chose.
      asker: `${name === undefined ? "No name" : `“${nameGiven(name)}”`}, a name nobody checked`,
      body: `Another program asks with a key, not iii's own agent. It came in through ${through === undefined ? "a worker that is not stated" : said(through)}.`,
      functionCallId: pending.function_call_id,
      functionId: function_id,
      kind: "approval",
      outsideChat: true,
      prompts: [],
      raisedAt: pending_at,
      reason: "The approval gate did not report which rule applied or why.",
      status: "open",
      title: callLabel,
      ...target,
    };
  }
  return {
    ...itemBase(source),
    kind: "approval",
    title: pending.summary ?? callLabel,
    body: `${source.summary}\n\nCall arguments (redacted):\n${args}`,
    prompts: [],
    functionId: function_id,
    functionCallId: pending.function_call_id,
    ...target,
    reason: "The approval gate did not report which rule applied or why.",
    status: "open",
    raisedAt: pending_at,
  };
};

export const questionItem = (
  source: NeedYouItem,
  entry: AskEntry,
  now: number
): Item => {
  const isExpired =
    entry.state === "expired" ||
    (entry.expires_at !== undefined && entry.expires_at <= now);
  const origin = itemBase(source);
  const base: Omit<Item, "expiresAt"> = {
    ...origin,
    asker: entry.asked_by ?? origin.asker,
    kind: "agent",
    title: entry.questions[0]?.header ?? source.summary,
    body: [
      entry.about.why,
      ...entry.questions.map((question) => question.question),
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n\n"),
    prompts: entry.questions.map((question) => ({
      label: question.header,
      choices: question.options.map((option) => option.label),
      multiple: question.multi_select,
      freeText: true,
    })),
    status: isExpired ? "expired" : "open",
    raisedAt: entry.asked_at,
  };
  return entry.expires_at === undefined
    ? base
    : { ...base, expiresAt: entry.expires_at };
};

/** A blocking ask that expired still needs to be resolved in its conversation. */
export const expiredQuestionItem = (
  source: NeedYouItem,
  entry: AskEntry
): Item => ({
  ...externalItem(source),
  title: entry.questions[0]?.header ?? source.title ?? source.summary,
  body: [
    "This question expired while the conversation was waiting. Open in chat to continue.",
    ...entry.questions.map((question) => question.question),
  ].join("\n\n"),
  status: "open",
});
