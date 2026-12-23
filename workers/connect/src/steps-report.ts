// connect::accounts::report for an account its worker's steps signed in: only that worker may say
// whether it still works, and what the row then says is connect's sentence for the kind it chose,
// never the worker's own words. The report keeps its original Account response, including a link
// to the service and the rendered reason.
import { Clock, Effect, Option } from "effect";
import { CurrentInvocation } from "iii-effect";

import { publicUrl, signInUrl } from "./accounts.ts";
import { AccountNotFound, NotOwner } from "./contracts.ts";
import type { Account, reportAccount } from "./contracts.ts";
import { rereadPages } from "./pages-reread.ts";
import { fromSaying, sayingOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  accountKey,
  accountsOfStep,
  announce,
  heldUnanswered,
  saidOf,
  stepAccounts,
  stepDisplayName,
} from "./steps-records.ts";
import type {
  ServicePhrase,
  StepAccount,
  StepService,
} from "./steps-records.ts";

type Report = typeof reportAccount.input.Type;

const REASONS: Readonly<
  Record<NonNullable<Report["kind"]> | "none", ServicePhrase>
> = {
  held_by_service: "steps.report.held",
  none: "steps.report.does-not-work",
  permission_missing: "steps.report.permission-missing",
  service_unavailable: "steps.report.unavailable",
  sign_in_again: "steps.report.sign-in-again",
};

/** The account as the reporting worker receives it. */
const shownAccount = (
  record: StepAccount,
  base: string,
  name: string
): Account => ({
  account: record.account,
  connected_at: record.connected_at,
  default: false,
  display_name: name,
  identity: record.identity,
  labels: [],
  scopes: [],
  service: record.service,
  services: [record.service],
  sign_in_url: signInUrl(base, record.service),
  status: record.status,
});

/**
 * What a report that says nothing against the sign-in leaves of an account: signed in as it was,
 * with why it does not work now. One nobody reached keeps what its worker last knew, and the time.
 * One that needs a sign-in goes on needing it.
 */
const keptSignedIn = (
  record: StepAccount,
  kind: "held_by_service" | "service_unavailable",
  reason: Said,
  at: string
): StepAccount | undefined => {
  if (record.status !== "connected") {
    return;
  }
  if (kind === "held_by_service") {
    return { ...record, checked_at: at, reason: sayingOf(reason) };
  }
  return record.reason === undefined
    ? { ...record, reason: sayingOf(reason) }
    : undefined;
};

/** An account as it was when its worker was asked about it. */
type Asked = Pick<StepAccount, "checked_at" | "connected_at">;

/** Whether an account was signed in again, or reported on, since its worker was asked. */
const movedOn = (record: StepAccount, asked: Asked | undefined): boolean =>
  asked !== undefined &&
  (record.connected_at !== asked.connected_at ||
    record.checked_at !== asked.checked_at);

/** The first day said stands while the worker keeps warning: a bridge that restarts says it anew. */
const firstSaid = (before: string | undefined, said: string | undefined) =>
  before !== undefined && said !== undefined && before < said ? before : said;

/**
 * Keeps what an account's own worker said of it now, and tells the engine when that changed it.
 * With `asked`, only while the account is still as it was then: a slow answer about the sign-in
 * before says nothing of the one made since. Such an answer says only whether it works, so the day
 * a report said it ends stands. Whether it was kept, and the reason in connect's words.
 */
export const keepStepAnswer = Effect.fnUntraced(function* keepStepAnswer(
  service: StepService,
  account: string,
  { ends_at: endsAt, kind, ok }: Pick<Report, "ends_at" | "kind" | "ok">,
  asked?: Asked
) {
  const reason = saidOf(REASONS[kind ?? "none"], service);
  const at = new Date(yield* Clock.currentTimeMillis).toISOString();
  const changed = yield* stepAccounts.modify(
    accountKey(service.id, account),
    (record) => {
      if (heldUnanswered(record) || movedOn(record, asked)) {
        return Option.none();
      }
      if (
        !ok &&
        (kind === "held_by_service" || kind === "service_unavailable")
      ) {
        return Option.fromUndefinedOr(keptSignedIn(record, kind, reason, at));
      }
      const { ends_at: ended, ...kept } = record;
      if (ok) {
        const { reason: _was, ...rest } = kept;
        const ends = asked === undefined ? firstSaid(ended, endsAt) : ended;
        return Option.some({
          ...rest,
          ...(ends === undefined ? undefined : { ends_at: ends }),
          checked_at: at,
          status: "connected" as const,
        });
      }
      return Option.some({
        ...kept,
        checked_at: at,
        reason: sayingOf(reason),
        status: "needs_sign_in" as const,
      });
    }
  );
  const { after, before } = Option.getOrUndefined(changed) ?? {};
  // Said again as it was, only its time is new: nobody is told. Nor of one that is still signed in:
  // its row says what is wrong.
  const same =
    before === undefined ||
    (!ok && after?.status === "connected") ||
    (ok
      ? before.status === "connected"
      : before.status === "needs_sign_in" &&
        before.reason?.id === sayingOf(reason).id);
  if (same) {
    // The time is new all the same: a page left open would soon call the account unchecked.
    if (before !== undefined) {
      yield* rereadPages;
    }
  } else {
    yield* announce(
      service,
      account,
      ok ? "connected" : "needs_sign_in",
      ok ? "steps.connected" : "steps.needs-sign-in"
    );
  }
  return { kept: before !== undefined, reason };
});

export const reportStep = (input: Report, service: StepService) =>
  Effect.gen(function* reporting() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== service.worker) {
      return yield* new NotOwner({ service: service.id });
    }
    const base = yield* publicUrl;
    yield* keepStepAnswer(service, input.account, input);
    const peers = yield* accountsOfStep(service.id);
    const now = peers.find((record) => record.account === input.account);
    if (now === undefined) {
      return yield* new AccountNotFound({
        account: input.account,
        available: [],
        service: service.id,
        sign_in_url: signInUrl(base, service.id),
      });
    }
    const shown = shownAccount(now, base, stepDisplayName(now, peers, service));
    return now.reason === undefined
      ? shown
      : { ...shown, reason: fromSaying(now.reason).text };
  });
