// The worker's functions on a test worker: connect::request stands in through withConnect, and
// connect::accounts::list answers as connect does (accounts kept under the suite `google`,
// filtered by the service asked for).
import { Effect, Layer, Predicate } from "effect";
import { implement, serve } from "iii-effect";
import { listAccounts } from "signalbox-connect/contracts";
import type { Account } from "signalbox-connect/contracts";
import type { Answer, Sent } from "signalbox-connect/testing";

import { agendaLive, freeBusyLive, listCalendarsLive } from "../src/agenda.ts";
import { createEventLive, getEventLive, respondLive } from "../src/events.ts";
import { settings } from "../src/settings.ts";

/** A field deep in an unknown value, such as a request's body, or undefined. */
export const at = (value: unknown, ...keys: string[]): unknown => {
  let inner = value;
  for (const key of keys) {
    inner = Predicate.hasProperty(inner, key) ? inner[key] : undefined;
  }
  return inner;
};

export const account = (
  name: string,
  services: string[] = ["google-calendar"],
  status: Account["status"] = "connected"
): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?account=${name}`,
  status,
  ...(status === "connected" ? {} : { reason: "Google ended the sign-in." }),
});

export const functions = (
  accounts: Account[] = [],
  tuned: Partial<typeof settings.schema.Type> = {}
) =>
  Layer.mergeAll(
    serve(
      agendaLive,
      listCalendarsLive,
      freeBusyLive,
      getEventLive,
      createEventLive,
      respondLive
    ).pipe(
      Layer.provide(
        settings.of({
          agendaDays: 7,
          concurrency: 4,
          mostEvents: 250,
          ...tuned,
        })
      )
    ),
    serve(
      implement(listAccounts, (given) =>
        Effect.succeed({
          accounts: accounts.filter(
            (each) =>
              given.service === undefined || each.service === given.service
          ),
        })
      )
    )
  );

/** Google's answer: 200 with the body, or 404 as Google words it for a route not given. */
export const google =
  (route: (sent: Sent) => unknown) =>
  (sent: Sent): Answer => {
    const body = route(sent);
    return body === undefined
      ? {
          body: { error: { code: 404, message: "Not Found" } },
          status: 404,
        }
      : { body, status: 200 };
  };

export { withConnect } from "signalbox-connect/testing";
