// connect::accounts::report for an account its worker's steps signed in: only that worker may say
// whether it still works, and what the row then says is connect's sentence for the kind it chose,
// never the worker's own words. The answer is the account as connect::accounts::list would show
// one, with no token, scope or link of its own.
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

/** A step account as connect's account listings show one. */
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
        const { reason: was, ...rest } = record;
        return record.status === "connected" && was === undefined
          ? Option.none()
          : Option.some({ ...rest, status: "connected" as const });
      }
      return Option.some({
        ...record,
        reason: sayingOf(reason),
        status: "needs_sign_in" as const,
      });
    });
    if (Option.isSome(changed)) {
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
