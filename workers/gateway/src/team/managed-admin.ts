// The administrator rows' gate (contract v3.3). An administrator session is
// one Access issued at row 14: verifySession reports admin: true for it only,
// and it lasts 15 minutes. The worker checks it itself, decodes the body,
// checks it again, then acts, and journals the step after the second check.
// No caller name stands in for this check: any worker can call any function.
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";
import type { Principal, boundAccessClient } from "access/client";

import { outcomeOf } from "./managed-admin-audit.ts";
import type { AdminAction, RecordAdmin } from "./managed-admin-audit.ts";
import { frame, readBody, unavailable, unknown } from "./managed-framing.ts";
import type { Answer, JsonObject, Row } from "./managed-framing.ts";

export type AdminAccess = Pick<
  ReturnType<typeof boundAccessClient>,
  "verifySession"
>;

// `applied` marks a success that changed something outside this worker, so
// a journal row that cannot be written leaves it 502, never 503.
export type StepResult =
  | {
      readonly data: Buffer;
      readonly journal: boolean;
      readonly applied?: true;
      /** A success that is not yet complete is audited as uncertain. */
      readonly outcome?: "uncertain";
    }
  | { readonly answer: Answer; readonly journal: boolean };

// One administrator row: how it reads its body, which account slot a row
// names, and what it does once both checks have passed.
export interface AdminStep<I> {
  readonly action: AdminAction;
  readonly decode: (value: JsonObject, bytes: Buffer) => I | undefined;
  readonly account?: (input: I) => string;
  readonly run: (
    principal: Principal,
    session: string,
    input: I,
    signal: AbortSignal,
    remainingMs: () => number
  ) => Promise<StepResult>;
}

export interface AdminDeps {
  readonly access: AdminAccess;
  readonly record: RecordAdmin;
  readonly serving: () => boolean;
  readonly now: () => number;
}

type Gate =
  | { readonly ok: true; readonly principal: Principal }
  | { readonly ok: false; readonly answer: Answer; readonly actor?: string };

const denied: Answer = { status: 401, code: "access_denied" };
const forbidden: Answer = { status: 403, code: "access_denied" };
const limited: Answer = { status: 429, code: "rate_limited", retryAfter: 1 };
const invalid: Answer = { status: 400, code: "invalid_request" };

// A session that verifies but is not an unexpired administrator session is
// 403, and its caller is known, so the refusal is journaled.
export const checkAdmin = async (
  deps: Pick<AdminDeps, "access" | "now">,
  session: string,
  signal: AbortSignal
): Promise<Gate> => {
  let principal: Principal;
  try {
    principal = await deps.access.verifySession(session, signal);
  } catch (error) {
    if (isAccessDenied(error)) {
      return { ok: false, answer: denied };
    }
    if (isAccessForbidden(error)) {
      return { ok: false, answer: forbidden };
    }
    return {
      ok: false,
      answer: isAccessRateLimited(error) ? limited : unavailable,
    };
  }
  if (!principal.admin || !(principal.expiresAt > deps.now())) {
    return { ok: false, answer: forbidden, actor: principal.caller };
  }
  return { ok: true, principal };
};

export const JOURNAL_MS = 5000;

const deadline = (res: ServerResponse, ms: number) => {
  const closed = new AbortController();
  res.once("close", () => {
    closed.abort();
  });
  return AbortSignal.any([closed.signal, AbortSignal.timeout(ms)]);
};

export type AdminOutcome =
  | { readonly data: Buffer }
  | { readonly answer: Answer; readonly framing?: true };

export const serveAdmin = async <I>(
  deps: AdminDeps,
  step: AdminStep<I>,
  req: IncomingMessage,
  res: ServerResponse,
  row: Row
): Promise<AdminOutcome> => {
  const framed = frame(req, row);
  if (!framed.ok || framed.session === undefined) {
    return {
      answer: framed.ok ? invalid : framed.answer,
      framing: true,
    };
  }
  if (!deps.serving()) {
    return { answer: unavailable };
  }
  const { session } = framed;
  const end = performance.now() + row.deadlineMs;
  const signal = deadline(res, row.deadlineMs);
  // A journal row that cannot be written withholds the answer: a refusal or
  // read becomes 503, and a step that applied or may have applied is 502.
  const journaled = async (
    actor: string,
    input: I | undefined,
    result: AdminOutcome,
    applied = false,
    partial = false
  ): Promise<AdminOutcome> => {
    const status = "data" in result ? 200 : result.answer.status;
    try {
      await deps.record(
        {
          actor,
          action: step.action,
          account:
            input === undefined || step.account === undefined
              ? null
              : step.account(input),
          outcome: partial ? "uncertain" : outcomeOf(status),
        },
        // Its own bound, not the request's: a caller who hangs up after a
        // refusal still leaves the refused row.
        AbortSignal.timeout(JOURNAL_MS)
      );
      return result;
    } catch {
      return { answer: status === 502 || applied ? unknown : unavailable };
    }
  };
  const first = await checkAdmin(deps, session, signal);
  if (!first.ok) {
    return first.actor === undefined
      ? { answer: first.answer }
      : await journaled(first.actor, undefined, { answer: first.answer });
  }
  const actor = first.principal.caller;
  const body = await readBody(req, row.maxBodyBytes, signal);
  const input = body.ok ? step.decode(body.value, body.bytes) : undefined;
  if (!deps.serving()) {
    return { answer: unavailable };
  }
  const second = await checkAdmin(deps, session, signal);
  if (!second.ok || second.principal.caller !== actor) {
    return await journaled(actor, undefined, {
      answer: second.ok ? forbidden : second.answer,
    });
  }
  if (input === undefined) {
    return await journaled(actor, undefined, { answer: invalid });
  }
  if (!deps.serving()) {
    return { answer: unavailable };
  }
  let result: StepResult;
  try {
    result = await step.run(second.principal, session, input, signal, () =>
      Math.max(0, Math.floor(end - performance.now()))
    );
  } catch {
    // A step reports its own outcomes; anything it throws may have applied.
    result = { answer: unknown, journal: true };
  }
  const outcome: AdminOutcome =
    "data" in result ? { data: result.data } : { answer: result.answer };
  return result.journal
    ? await journaled(
        actor,
        input,
        outcome,
        "data" in result && result.applied === true,
        "data" in result && result.outcome === "uncertain"
      )
    : outcome;
};
