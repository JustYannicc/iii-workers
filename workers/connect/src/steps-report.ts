// connect::accounts::report for an account its worker's steps signed in: only that worker may say
// whether it still works, and what the row then says is connect's sentence for the kind it chose,
// never the worker's own words. The report keeps its original Account response, including a link
// to the service and the rendered reason.
import { Effect, Option } from "effect";
import { CurrentInvocation } from "iii-effect";

import { publicUrl, signInUrl } from "./accounts.ts";
import { AccountNotFound, NotOwner } from "./contracts.ts";
import type { Account, reportAccount } from "./contracts.ts";
import { sayingOf } from "./said.ts";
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

/** The first day said stands while the worker keeps warning: a bridge that restarts says it anew. */
const firstSaid = (before: string | undefined, said: string | undefined) =>
  before !== undefined && said !== undefined && before < said ? before : said;

export const reportStep = (input: Report, service: StepService) =>
  Effect.gen(function* reporting() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== service.worker) {
      return yield* new NotOwner({ service: service.id });
    }
    const base = yield* publicUrl;
    const key = accountKey(service.id, input.account);
    const reason = saidOf(REASONS[input.kind ?? "none"], service);
    const changed = yield* stepAccounts.modify(key, (record) => {
      if (heldUnanswered(record)) {
        return Option.none();
      }
      if (input.ok) {
        const { ends_at: ended, reason: was, ...rest } = record;
        const ends = firstSaid(ended, input.ends_at);
        return record.status === "connected" &&
          was === undefined &&
          ended === ends
          ? Option.none()
          : Option.some({
              ...rest,
              ...(ends === undefined ? undefined : { ends_at: ends }),
              status: "connected" as const,
            });
      }
      const { ends_at: _ended, ...kept } = record;
      return Option.some({
        ...kept,
        reason: sayingOf(reason),
        status: "needs_sign_in" as const,
      });
    });
    if (
      Option.isSome(changed) &&
      (changed.value.before.status !== changed.value.after.status ||
        changed.value.before.reason !== changed.value.after.reason)
    ) {
      yield* announce(
        service,
        input.account,
        input.ok ? "connected" : "needs_sign_in",
        input.ok ? "steps.connected" : "steps.needs-sign-in"
      );
    }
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
    return now.reason === undefined ? shown : { ...shown, reason: reason.text };
  });
