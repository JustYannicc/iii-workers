// Telling the person that a mail they scheduled did not go out, through notify::send, and whoever
// observes the event. Neither says a subject, a text or an address.
import type { RefusedBy } from "connect/tool-contract";
import { onItsWay, Route } from "connect/tools";
import { Duration, Effect } from "effect";
import { call, implement, neverLanded, raise, saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { notify, withdraw } from "notify/contracts";

import { passing, throughOutage } from "./rows.ts";
import type { Scheduled } from "./scheduled-contracts.ts";
import { onScheduledNotSent } from "./scheduled-event-contracts.ts";
import { service } from "./service.ts";
import { momentOf } from "./times.ts";

export const onScheduledNotSentLive = implement(onScheduledNotSent, (sent) =>
  Effect.succeed(sent)
);

/**
 * Whether nobody can say that it did not go out. A row from an earlier version says only how often
 * it was tried, and that version tried again after an answer it lost: of its rows only a plain
 * refusal by Gmail itself says that the draft was still there.
 */
const mayHaveGoneOut = ({
  failure,
  gmail_status: status = 0,
  may_have_gone_out,
  send_attempts = 0,
}: Scheduled) =>
  may_have_gone_out ??
  (send_attempts > 0 &&
    (failure !== "ServiceRefused" || passing({ _tag: failure, status })));

const THERE = "The draft is still in Gmail: send it there.";
const AGAIN =
  "The draft is still in Gmail: send it there, or have it scheduled again.";

/** Of a draft nobody saw in the last try: they may have sent or deleted it themselves by now. */
const UNSEEN =
  "iii could not see whether the draft is still in Gmail: look there, and under Sent, before you send it.";

/** What the person can do now: on the tools' way no mail can be scheduled (send-by-tools.ts). */
const whatNow = ({ account, draft_unseen }: Scheduled) =>
  draft_unseen === true
    ? Effect.succeed(UNSEEN)
    : Route.pipe(
        Effect.map((route) => (route === "tools" ? THERE : AGAIN)),
        onItsWay(service, account),
        // Swallowed on purpose: a notice goes out whatever connect says.
        Effect.orElseSucceed(() => AGAIN)
      );

/** What keeps an account from being used, where a person sees it: connect refuses both the same. */
type Kept = "off" | "signed_out" | "unknown";

/**
 * What it is now, by the account's own record at connect: SignInRequired alone does not say whether a
 * sign-in is needed or Gmail is only turned off for the account. A record that cannot be read keeps no
 * notice back.
 */
const keptNow = (account: string): Effect.Effect<Kept, never, IIIWorker> =>
  service.find(account).pipe(
    Effect.map(({ services, status }): Kept => {
      if (!services.includes(service.service.id)) {
        return "off";
      }
      return status === "needs_sign_in" ? "signed_out" : "unknown";
    }),
    // connect may not know Gmail yet, which its kit makes a defect.
    Effect.catchDefect(() => Effect.succeed("unknown" as const)),
    Effect.orElseSucceed(() => "unknown" as const)
  );

const KEPT: Record<Kept, string> = {
  off: "Gmail is turned off for that account. Turn it on under What it may do in the account's menu, on the Connections page in iii's console.",
  signed_out:
    "the account needs you to sign in again, on the Connections page in iii's console.",
  // It may work again by now.
  unknown:
    "Gmail could not be used for that account when the mail was due. The Connections page in iii's console shows how the account stands.",
};

/** The same for the sign-in Google's tools take, which signing in to the account does not mend. */
const NO_SIGN_IN_FOR_AGENTS =
  "iii has no sign-in for agents that works for that account, and it was to go out with one. That is not the account's own sign-in.";

/** Who refused a call of Google's own tools. */
const REFUSED: Record<RefusedBy, string> = {
  administrator:
    "an administrator of that account does not let agents send its mail.",
  gone: "Google no longer offers what sending it needs.",
  limit: "Google takes no more calls from iii for now.",
  person: "Google asked for a yes to it, and the answer was no.",
  question:
    "Google wants your own yes to it first, and iii cannot ask you that for a scheduled mail.",
};

/** Why it was not sent, and what the person can do. */
const whyNot = (row: Scheduled, kept: Kept, again: string) => {
  if (row.status === "changed") {
    // One from before the worker kept which draft was approved: nobody can say that it changed.
    return row.draft_message_id === undefined
      ? `it was scheduled before an update, and what you approved then was not kept. ${again}`
      : `its draft changed after you approved it. ${again}`;
  }
  if (row.failure === "SignInRequired") {
    const why =
      row.by_tools === true && kept !== "off"
        ? NO_SIGN_IN_FOR_AGENTS
        : KEPT[kept];
    return `${why} ${again}`;
  }
  if (row.failure === "AccountNotFound") {
    return `no account of that name is connected any more. Connect it on the Connections page in iii's console. ${again}`;
  }
  if (row.failure === "AccountChanged") {
    const where =
      row.draft_unseen === true
        ? "iii could not see whether the draft is still in Gmail of the account you scheduled it from: look there, and under Sent, before you send it."
        : "The draft is still in Gmail of the account you scheduled it from: send it there.";
    return `another Google account is connected under that name now, and a mail never goes out as somebody else. ${where}`;
  }
  if (row.failure === "OutcomeUnknown") {
    return `it was cut short before Gmail was asked. ${again}`;
  }
  if (row.failure === "NotBegun") {
    return `iii was stopped just as the mail was scheduled, and found it only after its time. ${again}`;
  }
  const by = row.failure === "QuestionOpen" ? "question" : row.refused_by;
  if (by !== undefined) {
    return `${REFUSED[by]} ${again}`;
  }
  if (row.failure === "ToolNotListed") {
    return `iii was not ready to send it, as right after an update. ${again}`;
  }
  const failure = { _tag: row.failure ?? "", status: row.gmail_status ?? 0 };
  return passing(failure)
    ? `Gmail could not be reached or had no time for it. ${again}`
    : `Gmail refused it. ${again}`;
};

/** One notice for each mail, however often it is given: notify sends none twice under the same id. */
export const noticeIdOf = (id: string) => `scheduled/${id}`;

const noticeOf = (
  row: Scheduled,
  kept: Kept,
  again: string
): typeof notify.input.Type => {
  const when = momentOf(row.send_at_given ?? row.send_at)?.said ?? row.send_at;
  const mail = `The mail you scheduled for ${when} from the account ${JSON.stringify(row.account)}`;
  const deliveryId = noticeIdOf(row.id);
  return mayHaveGoneOut(row)
    ? {
        body: "Gmail did not say whether it sent a mail you scheduled. Open Inbox in iii to see which.",
        deliveryId,
        details: `${mail} may have gone out: Gmail did not say. It is not sent again. Look in Gmail whether it is under Sent or still a draft.`,
        title: "A scheduled mail may have gone out",
      }
    : {
        body: "A mail you scheduled in Gmail did not go out. Open Inbox in iii to see why.",
        deliveryId,
        details: `${mail} was not sent, because ${whyNot(row, kept, again)}`,
        title: "A scheduled mail was not sent",
      };
};

/**
 * Tells the person, and says whether that is known to have reached them; when not, how long their
 * chat asked to be left alone, if it did.
 */
export const tellPerson = (row: Scheduled) =>
  Effect.all([
    row.failure === "SignInRequired"
      ? keptNow(row.account)
      : Effect.succeed<Kept>("unknown"),
    whatNow(row),
  ]).pipe(
    Effect.flatMap(([kept, again]) => call(notify, noticeOf(row, kept, again))),
    Effect.as({ told: true as const }),
    // notify has it: it still tries, gave up after a day, or cannot say whether it arrived. iii shows
    // it either way, and under its id it would not be sent again.
    Effect.catchTag(
      ["DeliveryPending", "DeliveryExpired", "DeliveryUnknown"],
      () => Effect.succeed({ told: true as const })
    ),
    Effect.catchTag("TooFast", ({ retry_after_seconds }) =>
      Effect.succeed({
        told: false as const,
        wait: Duration.seconds(retry_after_seconds),
      })
    ),
    saidOnce("telling the person that a scheduled mail did not go out", {
      say: "kind",
    })
  );

/** The person has seen to it: its notice, if there is one, is over. */
export const takeBackNotice = (id: string) =>
  call(
    withdraw,
    { deliveryId: noticeIdOf(id) },
    { timeout: "10 seconds" }
  ).pipe(
    saidOnce("taking back the notice about a scheduled mail", { say: "kind" }),
    Effect.asVoid
  );

/** Raises the event for whoever observes it. */
export const raiseNotSent = (row: Scheduled) =>
  raise(onScheduledNotSent, {
    account: row.account,
    draft_id: row.draft_id,
    event_id: row.id,
    may_have_gone_out: mayHaveGoneOut(row),
    reason: row.status === "changed" ? "changed" : "failed",
    send_at: row.send_at,
  }).pipe(
    Effect.retry({
      schedule: throughOutage,
      while: (failed) => neverLanded(failed, onScheduledNotSent),
    }),
    saidOnce("raising that a scheduled mail did not go out", { say: "kind" }),
    Effect.asVoid
  );
