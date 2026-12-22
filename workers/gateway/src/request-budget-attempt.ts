import { randomUUID } from "node:crypto";

import { Effect, Option } from "effect";
import type { Route } from "pool-routing";

import { bodyLimit } from "./request-body.ts";
import { classify, messages, responses } from "./request-budget-input.ts";
import { withRequestBudget } from "./request-budget.ts";
import type {
  BudgetRequest,
  BudgetStore,
  QuotaRequest,
} from "./request-budget.ts";
import type { Outcome, Router, Ticket } from "./routing/router.ts";
import { refusal } from "./routing/types.ts";
import type { Slot } from "./routing/types.ts";
import type { Verify } from "./team/dispatch-attempt.ts";

interface Services {
  readonly store: BudgetStore;
  readonly router: Pick<Router, "checkDispatch">;
  readonly verify: (signal: AbortSignal) => Verify;
  /** Trusted slots for this allowance, independent of the router's inventory. */
  readonly slots: readonly (Slot & {
    readonly endpoint: typeof responses | typeof messages;
  })[];
  /** Last synchronous ownership check and exact current inventory binding. */
  readonly current: (ticket: Ticket) => Route | undefined;
  /** Start one send synchronously on this ticket, without transport retries. */
  readonly send: (
    ticket: Ticket,
    request: QuotaRequest,
    signal: AbortSignal
  ) => Promise<Outcome>;
}

const allowed = (services: Services, ticket: Ticket, request: QuotaRequest) =>
  ticket.model === request.model &&
  services.slots.some(
    (slot) =>
      slot.endpoint === (request.kind === "messages" ? messages : responses) &&
      slot.provider === ticket.provider &&
      slot.account === ticket.account
  );

const permitted = (route: Route | undefined, ticket: Ticket) =>
  route?.billing === "quota" &&
  route.inactive !== true &&
  route.connected &&
  route.healthy &&
  route.provider === ticket.provider &&
  route.account === ticket.account &&
  route.model === ticket.model;

const forward = (
  services: Services,
  ticket: Ticket,
  request: QuotaRequest,
  signal: AbortSignal
) =>
  Effect.gen(function* authorize() {
    const principal = yield* services.verify(signal);
    if (signal.aborted) {
      return yield* refusal("unavailable");
    }
    yield* services.router.checkDispatch(ticket, principal, request.model);
    return yield* Effect.tryPromise({
      try: async (interrupt) => {
        const stop = AbortSignal.any([signal, interrupt]);
        if (
          !allowed(services, ticket, request) ||
          !permitted(services.current(ticket), ticket) ||
          stop.aborted
        ) {
          throw refusal("unavailable");
        }
        return await services.send(ticket, request, stop);
      },
      catch: () => refusal("unavailable"),
    });
  });

// Capture the complete message once, before any HTTP adaptation. The caller
// owns quota-only admission, retry after definite rejection, and settlement.
// Only the ticket ID survives a retry of the debit. A new send needs a new ticket.
export const budgetedMessage = (
  services: Services,
  input: BudgetRequest,
  signal: AbortSignal
) => {
  if (input.body.length > bodyLimit) {
    return { kind: "denied" } as const;
  }
  const original = { ...input, body: Buffer.from(input.body) };
  const request = Option.getOrUndefined(classify(original));
  if (!request) {
    return { kind: "denied" } as const;
  }
  if (request.kind === "discover") {
    return {
      kind: "discovery",
      read: Effect.suspend(() =>
        withRequestBudget(
          services.store,
          { id: randomUUID(), retry: false, signal },
          original,
          () => refusal("denied")
        )
      ),
    } as const;
  }
  const attempt = (admitted: Ticket) => {
    const ticket = Object.freeze({ ...admitted });
    if (!allowed(services, ticket, request)) {
      return Effect.succeed({ kind: "denied" } as const);
    }
    return withRequestBudget(
      services.store,
      { id: ticket.id, retry: ticket.attempt === 2, signal },
      original,
      (checked, stop) => forward(services, ticket, checked, stop)
    );
  };
  return { kind: "request", model: request.model, attempt } as const;
};
