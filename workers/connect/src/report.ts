// connect::accounts::report: a service's own worker says whether one of its accounts works, for a
// key no HTTP request of connect's can test (a 1Password service account's, which only its SDK
// signs in with). Only the worker that registered the service may report; what it says is the
// account's state on the Accounts page.
import { Effect, Option, Struct } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  announceConnected,
  findAccount,
  findService,
  keyNeverWorked,
  MISSES,
  needsSignIn,
  now,
  publicAccount,
  sameKey,
  modifyAccount,
  storedAccount,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { NotOwner, reportAccount } from "./contracts.ts";
import { callerOwns } from "./owner-only.ts";
import { rereadPages } from "./pages-reread.ts";
import { nameOf, say } from "./said.ts";
import type { RegisteredName, Said } from "./said.ts";
import { findStepService } from "./steps-records.ts";
import { reportStep } from "./steps-report.ts";

/** What the row says for each kind a worker may report, in connect's words, with what to do. */
const reportSaid = (
  service: RegisteredName,
  kind:
    | "sign_in_again"
    | "permission_missing"
    | "service_unavailable"
    | "held_by_service"
    | undefined
): Said => {
  if (kind === "sign_in_again") {
    return say("report.sign-in-again", { service });
  }
  if (kind === "permission_missing") {
    return say("report.permission-missing", { service });
  }
  if (kind === "service_unavailable") {
    return say("report.unavailable", { service });
  }
  if (kind === "held_by_service") {
    return say("report.held", { service });
  }
  return say("report.does-not-work", { service });
};

/** The worker's ok is a key's check: one nobody had checked is known to work from now on. */
const workedAt = (record: AccountRecord, at: string) =>
  keyNeverWorked(record) ? { key_worked_at: at } : {};

export const reportAccountLive = implement(reportAccount, (input) =>
  Effect.gen(function* report() {
    const log = yield* EvlogLogger;
    const steps = yield* findStepService(input.service);
    if (Option.isSome(steps)) {
      log.set({
        connect: {
          account: input.account,
          ok: input.ok,
          service: input.service,
        },
      });
      return yield* reportStep(input, steps.value);
    }
    const service = yield* findService(input.service);
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    log.set({
      connect: {
        account: input.account,
        caller: caller ?? "unnamed",
        ok: input.ok,
        service: service.id,
      },
    });
    // The same owner every door asks for: for a key only its owner reads, keyOwnerOf's.
    if (!(yield* callerOwns(service.id))) {
      return yield* new NotOwner({ service: service.id });
    }
    // Only a key its own worker checks, in a suite of its own: another worker's new id in an
    // existing suite would otherwise set the state of that suite's accounts.
    const suite = suiteOf(service);
    if (
      service.auth.type !== "api_key" ||
      service.auth.checked_by !== "worker" ||
      suite !== service.id
    ) {
      return yield* new NotOwner({ service: service.id });
    }
    // What the person reads, on the page and in the announcement: connect's own words for the
    // kind the worker chose. The worker's reason is its own text, which may pass on its service's,
    // so it is not kept.
    const reason = reportSaid(nameOf(service), input.kind);
    const record = yield* findAccount(suite, input.account, service.id);
    const revision = input.key_revision;
    if (revision === undefined) {
      log.set({ connect: { report_ignored: "missing_revision" } });
      return yield* publicAccount(record);
    }
    // Check the revision the worker actually read, including on every compare-and-set retry.
    const checked = (current: AccountRecord) => {
      const matches =
        current.key_revision === revision &&
        sameKey(current, record) &&
        current.account_id === record.account_id;
      if (!matches) {
        log.set({ connect: { report_ignored: "stale_revision" } });
      }
      return matches;
    };
    if (!checked(record)) {
      return yield* publicAccount(record);
    }
    if (input.ok) {
      const at = yield* now;
      const changed = yield* modifyAccount(record, (current) =>
        checked(current)
          ? Option.some({
              ...Struct.omit(current, ["reason", ...MISSES]),
              checked_at: at,
              proved_at: at,
              ...workedAt(current, at),
              status: "connected" as const,
            })
          : Option.none()
      );
      if (Option.isSome(changed)) {
        const { before, after } = changed.value;
        const news =
          before.status === "needs_sign_in" ||
          before.reason !== undefined ||
          keyNeverWorked(before);
        // With no news, only the time is new, or what a check missed: an open page shows the old one.
        yield* news
          ? announceConnected(suiteName(service), after, at)
          : rereadPages;
      }
    } else {
      yield* needsSignIn(
        record,
        suiteName(service),
        reason,
        undefined,
        checked
      );
    }
    const after = yield* storedAccount(record);
    return yield* publicAccount(Option.getOrElse(after, () => record));
  })
);
