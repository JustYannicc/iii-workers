// Words for an account's limit resets. Nothing here is guessed: a reset whose limits the vendor
// does not name says so, and an unknown always comes with its reason.
import type {
  AccountResets,
  Reset,
  ResetHolder,
  ResetProvider,
  ResetRefused,
  ResetResult,
} from "../../src/resets-contract.ts";
import { accountEmail, accountTag, nameInQuestion } from "./account-name.ts";
import { leftText, planName, plural } from "./format.ts";
import { leftShare, windowLabel } from "./limits.ts";
import { formatMoment, readerFormat } from "./pool/moments.ts";
import type { LimitWindow } from "./types.ts";

export type ReadResets = Extract<AccountResets, { state: "read" }>;

const { timeZone: here } = readerFormat;

/** "23.12.2026, 14:46" in the reader's time zone, whatever the browser's language. */
export const dayText = (at: string, timeZone = here) =>
  formatMoment(
    at,
    { locale: "de-DE", timeZone },
    {
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      month: "2-digit",
      year: "numeric",
    }
  );

export const timeText = (at: string, timeZone = here) =>
  formatMoment(
    at,
    { locale: "de-DE", timeZone },
    { hour: "2-digit", minute: "2-digit" }
  );

/** When a count was read: "14:46", with the day when that was not today. */
export const readText = (at: string, now: number, timeZone = here) => {
  const day = (moment: string) => dayText(moment, timeZone).split(",", 1)[0];
  return day(at) === day(new Date(now).toISOString())
    ? timeText(at, timeZone)
    : dayText(at, timeZone);
};

const vendorName = (provider: ResetProvider) =>
  provider === "claude" ? "Claude" : "OpenAI";

/** What using one does, short enough for the row; the question says it in full. */
const refillsText = ({ left, refills, says }: Reset, vendor: string) => {
  const each = left === 1 ? "" : "each ";
  return {
    both: `${each}refills the 5-hour and the weekly limit`,
    fable: `${each}gives back Fable’s use of the week and refills any 5-hour limit`,
    five_hour: `${each}refills the 5-hour limit`,
    not_stated:
      says === undefined
        ? `${vendor} does not say which limits it refills`
        : `${vendor} says: “${says}”`,
    week: `${each}refills the weekly limit`,
  }[refills];
};

const untilText = ({ batches, left }: Reset) =>
  batches
    .map((batch) => {
      const until =
        batch.until === undefined
          ? "no end date"
          : `until ${dayText(batch.until)}`;
      return batch.left === left ? until : `${batch.left} ${until}`;
    })
    .join(", ");

const blockedText = ({ blocked, from }: Reset, vendor: string) => {
  if (blocked === undefined) {
    return;
  }
  const since = from === undefined ? "later" : `from ${dayText(from)}`;
  return {
    cooldown: `usable again ${since}`,
    needs_limit: "usable once a limit is reached",
    not_now: `${vendor} does not allow it right now`,
    not_started: `usable ${since}`,
    paused: `paused by ${vendor}`,
  }[blocked];
};

/** "2 resets · each refills the weekly limit · until 28.12.2026, 14:46" */
export const resetText = (reset: Reset, provider: ResetProvider) => {
  const vendor = vendorName(provider);
  return [
    plural(reset.left, "reset", "resets"),
    refillsText(reset, vendor),
    untilText(reset),
    blockedText(reset, vendor),
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
};

export const unknownText = (
  entry: Extract<AccountResets, { state: "unknown" }>
) => {
  const vendor = vendorName(entry.provider);
  const reason = {
    no_account_id: "the sign-in does not say whose OpenAI account it is",
    no_answer: `no answer from ${vendor}`,
    no_organization: `${vendor} did not say which organization the account belongs to`,
    no_record: "the gateway cannot read its record of earlier uses",
    not_allowed: "this sign-in may not read them",
    not_in_answer: `${vendor}'s answer says nothing about resets`,
    provider_error: `${vendor} answered with an error`,
    rate_limited: `${vendor} is limiting requests, try later`,
    signed_out: `${vendor} did not accept the sign-in`,
    turned_off: "the account is turned off",
    unreadable: `${vendor}'s answer could not be read`,
  }[entry.reason];
  return `Unknown: ${reason}.`;
};

/** What is left in the words and the rounding of the account's row, and when it refills anyway. */
const nowText = (label: string, window: LimitWindow | undefined) => {
  const share = window === undefined ? null : leftShare(window);
  const left =
    share === null
      ? "how much is left now is unknown"
      : `${leftText(share * 100)} left now`;
  const refill =
    window?.resetsAt === undefined
      ? "when it refills by itself is unknown"
      : `refills by itself ${dayText(window.resetsAt)}`;
  return `${label} limit: ${left}, ${refill}.`;
};

/** The limits a reset touches as they are now, one line each. What is not known says so. */
const affectedLines = (
  refills: Reset["refills"],
  windows: readonly LimitWindow[]
) => {
  const line = (label: string) =>
    nowText(
      label,
      windows.find((window) => windowLabel(window) === label)
    );
  switch (refills) {
    case "both": {
      return [line("5-hour"), line("Weekly")];
    }
    case "fable": {
      return [line("Weekly (Fable)"), line("Weekly"), line("5-hour")];
    }
    case "five_hour": {
      return [line("5-hour")];
    }
    case "week": {
      return [line("Weekly")];
    }
    case "not_stated": {
      return windows.length === 0
        ? [
            "How much of its limits is left now and when they refill by themselves is unknown.",
          ]
        : windows.map((window) => nowText(windowLabel(window), window));
    }
    default: {
      return refills satisfies never;
    }
  }
};

/** "Claude account anna@example.com · Max 20x · organization “Example” · claude-bbbbbb." */
const holderText = (
  holder: ResetHolder,
  { index, provider }: Pick<ReadResets, "index" | "provider">,
  live: boolean
) => {
  const email = live ? undefined : accountEmail(holder);
  const parts = [
    email,
    holder.plan === undefined ? undefined : planName(holder.plan),
    holder.organization === undefined || live
      ? undefined
      : `organization “${holder.organization}”`,
    accountTag({ index, label: holder.label }),
  ].filter((part) => part !== undefined);
  return `${provider === "claude" ? "Claude" : "Codex"} account ${parts.join(" · ")}.`;
};

/**
 * The question before a use: whose account it is as just read, what it refills, how those limits
 * stand by themselves, that it is final, and how many are left.
 */
export const question = (
  holder: ResetHolder,
  reset: Reset,
  entry: Pick<ReadResets, "index" | "limits" | "provider">,
  /** On a stream or a shared screen: the account goes by its tag. */
  live = false
) => {
  const { limits, provider } = entry;
  const vendor = vendorName(provider);
  const quoted = reset.says === undefined ? "" : ` It says: “${reset.says}”.`;
  const does = {
    both: "It refills the 5-hour and weekly limits now.",
    fable:
      "It gives back what Fable used of the week and refills the 5-hour limit, if the account has one. What other models used of the week stays used.",
    five_hour: "It refills the 5-hour limit now.",
    not_stated: `${vendor} does not state which limits it refills.${quoted}`,
    week: "It refills the weekly limit now.",
  }[reset.refills];
  // Anthropic says so of its resets (its help page "What is a limit reset?"); OpenAI says nothing.
  const usual =
    provider === "claude" && ["both", "fable", "week"].includes(reset.refills)
      ? " The week still refills at its usual time too."
      : "";
  const after = reset.left - 1;
  const [first] = reset.batches;
  const severalEnds = new Set(reset.batches.map(({ until }) => until)).size > 1;
  const ends =
    first?.until === undefined
      ? `${vendor} gives no end date for it.`
      : `Unused, it ends ${dayText(first.until)}.`;
  return {
    lines: [
      holderText(holder, entry, live),
      `${does}${usual}`,
      ...affectedLines(reset.refills, limits?.windows ?? []),
      severalEnds
        ? `Of the ${reset.left}, this uses the one that ends first. ${ends}`
        : ends,
      `This cannot be undone. Left of this kind afterwards: ${after === 0 ? "none" : after}.`,
    ],
    title: `Use a limit reset on ${nameInQuestion({ ...holder, index: entry.index }, live)}?`,
  };
};

/** How a use went, in one or two sentences. */
export const outcomeText = ({
  earlier,
  limits,
  outcome,
  provider,
  warning,
}: ResetResult) => {
  const vendor = vendorName(provider);
  const text = {
    already_used: `${vendor} says this reset was already used.`,
    cooldown: `This press used nothing: ${vendor} wants a pause between resets. Try later.`,
    no_answer:
      "No answer came. The reset may have been used. It is not sent again by itself.",
    not_allowed: `This press used nothing: ${vendor} does not allow this sign-in to use resets.`,
    not_needed: `This press used nothing: ${vendor} says there is nothing to reset.`,
    not_offered: `This press used nothing: ${vendor} no longer offers this reset.`,
    not_sent: "This press used nothing: the proxy turned the request away.",
    rate_limited: `This press used nothing: ${vendor} is limiting requests. Try later.`,
    reset:
      limits === undefined
        ? "Reset used. The new limits could not be read yet."
        : `Reset used. New limits read ${timeText(limits.observedAt ?? "")}.`,
    signed_out: `This press used nothing: ${vendor} did not accept the sign-in.`,
  }[outcome];
  return [
    text,
    earlier === undefined
      ? undefined
      : `An earlier one, sent ${dayText(earlier)}, got no answer and may have been used.`,
    warning === undefined
      ? undefined
      : "The proxy may keep the account paused for a while.",
  ]
    .filter((part) => part !== undefined)
    .join(" ");
};

/** A press the gateway turned away before anything was sent. */
export const refusedText = ({ reason }: Pick<ResetRefused, "reason">) => {
  const why = {
    account_changed: "another account is behind this row now",
    account_gone: "the proxy no longer has this account",
    account_unreadable: "the account's resets could not be checked",
    busy: "another use of this account is still open",
    changed: "what is offered has changed since you were asked",
    no_record: "the gateway cannot keep its record of uses",
  }[reason];
  return `Nothing was sent: ${why}.`;
};

/** A use nobody answered: what is known, and what to do. `counted`: a number read since is shown. */
export const unansweredText = (
  {
    at,
    heldUntil,
  }: {
    readonly at: string;
    readonly heldUntil?: string;
  },
  counted = true
) => {
  if (heldUntil === undefined) {
    return counted
      ? `A reset was sent ${dayText(at)} and no answer came. The number above was read since: compare it before you use another.`
      : `A reset was sent ${dayText(at)} and no answer came. It may have been used.`;
  }
  return `A reset was sent ${dayText(at)} and no answer came. It may have been used. It is not sent again by itself. Read again after ${timeText(heldUntil)}; until then none can be used.`;
};
