import { getAccount, listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions on a test worker, with stand-ins for connect::request (answering as
// Gmail would) and connect::accounts::list, and the wide events kept. No engine, no connect, no
// Google.
import { Effect, Layer, ManagedRuntime, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { implement, memoryState, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import type { connectAccounts } from "removed-accounts/testing";

import { forgetting } from "../src/forgetting.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { workflowLayer } from "../src/workflows.ts";

export const account = (name: string, services = ["gmail"]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?service=gmail&account=${name}`,
  status: "connected",
});

export interface Options {
  /** The accounts connect lists; none unless given. */
  readonly accounts?: readonly Account[];
  readonly maxBodyChars?: number;
  readonly keepFinishedDays?: number;
  /** As a worker is before the configuration worker answered it: on the defaults. */
  readonly settingsUnread?: boolean;
  /** The worker the calls come from; none unless given. */
  readonly caller?: string;
  /** Holds Gmail's answer to a request until this is over, as a slow Gmail does. */
  readonly holding?: (sent: Sent) => Effect.Effect<void>;
  /** connect with accounts a test renames and removes, instead of `accounts`. */
  readonly connected?: ReturnType<typeof connectAccounts>;
}

export const gmail = (
  answer: (sent: Sent & { readonly account: string }) => Answer,
  options: Options = {}
) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const state = memoryState();
  const journalState = withJournalScopes(state);
  let onScope: ((scope: string) => void) | undefined;
  const connect = serve(
    implement(request, (given) =>
      Effect.gen(function* answered() {
        const input = asSent(given);
        sent.push(input);
        const named = input.account ?? "personal";
        yield* options.holding?.(input) ?? Effect.void;
        return { account: named, ...answer({ ...input, account: named }) };
      })
    )
  );
  const accounts =
    options.connected?.layer ??
    serve(
      implement(getAccount, (given) =>
        Effect.succeed(account(given.account ?? "personal"))
      ),
      implement(listAccounts, (given) =>
        Effect.succeed({
          accounts: (options.accounts ?? []).filter(
            (each) =>
              given.service === undefined || each.service === given.service
          ),
        })
      )
    );
  // Without a configuration worker here, the settings' own layer stays on the defaults, unread.
  const configured: Layer.Layer<
    Layer.Success<typeof settings.layer>,
    never,
    IIIWorker
  > = options.settingsUnread === true
    ? settings.layer
    : settings.of({
        dueLimit: 1000,
        eventAccounts: [],
        eventAttempts: 5,
        pollSeconds: 30,
        keepFinishedDays: options.keepFinishedDays ?? 30,
        maxAttachmentMegabytes: 10,
        maxBodyChars: options.maxBodyChars ?? 20_000,
        maxMessageMegabytes: 25,
        searchLimit: 20,
      });
  const layer = Layer.mergeAll(
    Layer.mergeAll(functions, forgetting).pipe(
      Layer.provide(configured),
      // No cron here: a clock's own timer calls the sweep when it is due.
      Layer.provide(workflowLayer({ sweep: false, worker: "gmail" }))
    ),
    connect,
    accounts
  ).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: options.caller ?? "test" },
        state: (id, payload) => {
          if (Predicate.hasProperty(payload, "scope")) {
            onScope?.(String(payload.scope));
          }
          return journalState(id, payload);
        },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    /** The wide event of the function `id`, once it has been written. */
    eventOf: async (id: string) => {
      const find = () =>
        events.find(
          (each) =>
            typeof each.iii === "object" &&
            each.iii !== null &&
            Reflect.get(each.iii, "function") === id
        );
      await Effect.runPromise(
        waitFor(`the wide event of ${id}`, () => find() !== undefined)
      );
      return find();
    },
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
    /**
     * One worker that lives across calls, as a process does, for what waits (scheduled sends).
     * Dispose it at the end of the test.
     */
    runtime: (seen?: (scope: string) => void) => {
      onScope = seen;
      const runtime = ManagedRuntime.make(layer);
      return {
        dispose: async () => {
          await runtime.dispose();
        },
        run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
          await runtime.runPromise(Effect.result(effect)),
      };
    },
    sent,
    state,
  };
};

/** Google's answer: a status and a body. */
export const ok = (body: unknown): Answer => ({ body, status: 200 });
export const refused = (status: number, message: string): Answer => ({
  body: { error: { code: status, message } },
  status,
});

/** Text as Gmail carries it in a part: base64url. */
export const b64 = (text: string) =>
  Buffer.from(text, "utf-8").toString("base64url");
