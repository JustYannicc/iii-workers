// The worker's functions on a test worker, with a stand-in for connect that answers as Zendesk
// would, by method and path, at one account's subdomain. No engine, no connect, no Zendesk.
import assert from "node:assert/strict";

import type { ServiceUnavailable } from "connect/service";
import { withConnect } from "connect/testing";
import type { Answer, Sent, StandInOptions } from "connect/testing";
import { Layer, Result } from "effect";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

/** The settings as they stand unless a person changes them. */
export const SETTINGS = {
  dueLimit: 1000,
  eventAccounts: [],
  eventAttempts: 5,
  pageSize: 25,
  pollSeconds: 60,
  reportTicketChanges: false,
};

/** The worker with every request answered by one function, and who calls it. */
export const answering = (
  /** One of connect's own failures stands for no answer of Zendesk's. */
  answer: (sent: Sent) => Answer | ServiceUnavailable,
  {
    caller,
    others,
    pageSize = 25,
    site = "acme",
  }: {
    readonly caller?: string;
    /** Stand-ins for other workers' functions, such as the gate's. */
    readonly others?: Layer.Layer<never, never, IIIWorker>;
    readonly pageSize?: number;
    readonly site?: string;
  } = {},
  /** What the stand-in for connect knows, in place of an account at Zendesk. */
  known?: StandInOptions
) => {
  const served = serve(...functions).pipe(
    Layer.provide(settings.of({ ...SETTINGS, pageSize }))
  );
  const connected = known ?? { account: { site }, service: service.service };
  return withConnect(
    others === undefined ? served : Layer.mergeAll(served, others),
    answer,
    caller === undefined
      ? connected
      : { ...connected, caller: { worker: caller } }
  );
};

export const zendesk = (
  answers: Readonly<Record<string, Answer | ((sent: Sent) => Answer)>>,
  options: Parameters<typeof answering>[1] = {},
  known?: StandInOptions
) =>
  answering(
    (sent) => {
      const answer = answers[`${sent.method} ${sent.path}`];
      if (answer === undefined) {
        return {
          body: { description: "Not found", error: "RecordNotFound" },
          status: 404,
        };
      }
      return typeof answer === "function" ? answer(sent) : answer;
    },
    options,
    known
  );

export const ok = (body: unknown, status = 200): Answer => ({ body, status });

/** A ticket as Zendesk sends it, at a subdomain. */
export const rawTicket = (id: number, site = "acme", more = {}) => ({
  assignee_id: null,
  created_at: "2026-12-01T09:00:00Z",
  description: "The printer is jammed.",
  group_id: 360,
  id,
  organization_id: null,
  priority: "high",
  requester_id: 901,
  status: "open",
  subject: "Printer jam",
  tags: ["hardware"],
  type: null,
  updated_at: "2026-12-02T10:00:00Z",
  url: `https://${site}.zendesk.com/api/v2/tickets/${id}.json`,
  via: { channel: "email", source: {} },
  ...more,
});

/** The value of a call that must succeed; the failure, printed, when it did not. */
export const success = <A>(result: Result.Result<A, unknown>): A => {
  if (Result.isFailure(result)) {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

/** The ticket fields of a request's body, as the worker sent them. */
export const ticketSent = (sent: Sent | undefined): Record<string, unknown> => {
  const ticket: unknown =
    typeof sent?.body === "object" && sent.body !== null
      ? Reflect.get(sent.body, "ticket")
      : undefined;
  assert.ok(
    typeof ticket === "object" && ticket !== null,
    "no ticket was sent"
  );
  return Object.fromEntries(Object.entries(ticket));
};
