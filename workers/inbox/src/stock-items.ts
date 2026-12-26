import type { Item } from "./contracts.ts";
import { isOutside } from "./decide/gate.ts";
import { nameGiven, onOneLine, said } from "./decide/shown.ts";
import { excerptText } from "./excerpt.ts";
import type {
  AskEntry,
  NeedYouItem,
  PendingRecord,
} from "./stock-contracts.ts";

/** The worker through which a person's own click on a page of iii's asks for their yes. */
export const CLICKS = "page-calls";

const itemBase = (source: NeedYouItem) => ({
  id: source.id,
  asker: source.subagent?.name ?? source.title ?? source.harness,
  raisedAt: source.since_ms,
  sessionId: source.session_id,
});

/** A held call whose details could not be read: it waits, and nothing more is said of it. */
const unreadCall = (source: NeedYouItem): Item => {
  const outside = isOutside(source);
  const { function_call_id: functionCallId } = source.ref;
  return {
    ...itemBase(source),
    // The harness's own words for it could hold a name whoever asks chose.
    asker: outside ? "Another program, with a key" : "An agent",
    body: `${outside ? "A call from outside iii's own agent waits." : "A call from a chat waits."} Its details could not be read just now.`,
    kind: "external",
    prompts: [],
    status: "open",
    title: "A held call",
    ...(outside && { outsideChat: true }),
    // Names the call, so that the next request under it is told as one of its own.
    ...(source.kind === "approval" &&
      functionCallId !== undefined && { functionCallId }),
  };
};

export const externalItem = (source: NeedYouItem): Item =>
  source.kind === "approval" || isOutside(source)
    ? unreadCall(source)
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
  const { arguments_excerpt: excerpt, pending_at } = pending;
  const functionId = onOneLine(pending.function_id);
  const namespace =
    pending.namespace === undefined ? undefined : onOneLine(pending.namespace);
  const callLabel =
    namespace !== undefined && namespace.length > 0
      ? `${namespace}/${functionId}`
      : functionId;
  const target = namespace === undefined ? {} : { namespace };
  if (isOutside(pending)) {
    const { asked_by: name, held_by: through } = pending;
    return {
      ...itemBase(source),
      // The harness's own words for it could hold a name whoever asks chose.
      asker: `${name === undefined ? "No name" : `“${nameGiven(name)}”`}, a name nobody checked`,
      body:
        through === CLICKS
          ? `Not iii's own agent asks. It came in through ${CLICKS}, which asks for what somebody clicked on a page in iii.`
          : `Another program asks with a key, not iii's own agent. It came in through ${through === undefined ? "a worker that is not stated" : said(through)}.`,
      functionCallId: pending.function_call_id,
      functionId,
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
  const folder = pending.access_request?.requested_root;
  const asked =
    pending.kind === "filesystem_access"
      ? `Allow access to ${folder === undefined ? "a folder that is not stated" : said(folder)}`
      : `Call ${functionId}`;
  const args =
    excerpt === undefined || excerpt === null
      ? "Its arguments are not stated."
      : `Call arguments (redacted):\n${excerptText(excerpt)}`;
  const { asked_by: chat = pending.session_title } = pending;
  return {
    ...itemBase(source),
    // Only what the gate says.
    asker: chat === undefined ? "An agent" : said(chat),
    kind: "approval",
    title: pending.summary === undefined ? callLabel : said(pending.summary),
    body: `${asked}\n\n${args}`,
    prompts: [],
    functionId,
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
