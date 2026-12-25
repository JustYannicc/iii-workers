// Telling the person that a mail they scheduled did not go out, through notify::send, and whoever
// observes the event. Neither says a subject, a text or an address.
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

/** Why it was not sent, and what the person can do. */
const whyNot = (row: Scheduled, kept: Kept) => {
  if (row.status === "changed") {
    // One from before the worker kept which draft was approved: nobody can say that it changed.
    return row.draft_message_id === undefined
      ? `it was scheduled before an update, and what you approved then was not kept. ${AGAIN}`
      : `its draft changed after you approved it. ${AGAIN}`;
  }
  if (row.failure === "SignInRequired") {
    return `${KEPT[kept]} ${AGAIN}`;
  }
  if (row.failure === "AccountNotFound") {
    return `no account of that name is connected any more. Connect it on the Connections page in iii's console. ${AGAIN}`;
  }
  if (row.failure === "AccountChanged") {
    return "another Google account is connected under that name now, and a mail never goes out as somebody else. The draft is still in Gmail of the account you scheduled it from: send it there.";
  }
  if (row.failure === "OutcomeUnknown") {
    return `it was cut short before Gmail was asked. ${AGAIN}`;
  }
  if (row.failure === "QuestionOpen" || row.refused_by === "question") {
    return `Google wants your own yes to it first, and iii cannot ask you that for a scheduled mail. ${THERE}`;
  }
  if (row.failure === "ToolNotListed") {
    return `iii was not ready to send it, as right after an update. ${THERE}`;
  }
  const failure = {
    _tag: row.failure ?? "",
    status: row.gmail_status ?? 0,
    ...(row.refused_by !== undefined && { by: row.refused_by }),
  };
  return passing(failure)
    ? `Gmail could not be reached or had no time for it. ${AGAIN}`
    : `Gmail refused it. ${AGAIN}`;
};

/** One notice for each mail, however often it is given: notify sends none twice under the same id. */
export const noticeIdOf = (id: string) => `scheduled/${id}`;

const noticeOf = (row: Scheduled, kept: Kept): typeof notify.input.Type => {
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
        details: `${mail} was not sent, because ${whyNot(row, kept)}`,
        title: "A scheduled mail was not sent",
      };
};

/**
 * Tells the person, and says whether that is known to have reached them; when not, how long their
 * chat asked to be left alone, if it did.
 */
export const tellPerson = (row: Scheduled) =>
  (row.failure === "SignInRequired"
    ? keptNow(row.account)
    : Effect.succeed<Kept>("unknown")
  ).pipe(
    Effect.flatMap((kept) => call(notify, noticeOf(row, kept))),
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
