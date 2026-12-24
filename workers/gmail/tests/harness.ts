import { listAccounts, request, SignInRequired } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions on a test worker, with stand-ins for connect::request (answering as
// Gmail would) and connect::accounts::list, and the wide events kept. No engine, no connect, no
// Google.
import { Duration, Effect, Layer, ManagedRuntime, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { implement, memoryState, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { notify } from "notify/contracts";
import type { Failure as NotifyFailure } from "notify/contracts";

import { functions } from "../src/functions.ts";
import { Waits } from "../src/scheduled-send.ts";
import { settings } from "../src/settings.ts";
import { workflowLayer } from "../src/workflows.ts";
import { FROM_HARNESS, gated } from "./gate.ts";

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
  /** Why a notice does not reach the person, by how many came before it; it does unless given. */
  readonly refusesNotice?: (
    before: number
  ) => typeof NotifyFailure.Type | undefined;
  /** Whether iii's state is away for the rows of the scheduled sends. */
  readonly isStateAway?: () => boolean;
  /** Whether the account has to be signed in again. */
  readonly isSignedOut?: () => boolean;
}

/** The waits of the scheduled sends, short enough for a test. */
const quick = Layer.succeed(Waits, {
  notices: Array.from({ length: 5 }, () => Duration.millis(50)),
  state: Duration.millis(50),
  tries: Array.from({ length: 4 }, () => Duration.millis(30)),
});

export const gmail = (
  answer: (sent: Sent & { readonly account: string }) => Answer,
  options: Options = {}
) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const told: (typeof notify.input.Type)[] = [];
  const state = memoryState();
  const connect = serve(
    implement(request, (given) =>
      Effect.suspend(() => {
        const input = asSent(given);
        sent.push(input);
        const named = input.account ?? "personal";
        return options.isSignedOut?.() === true
          ? Effect.fail(
              new SignInRequired({
                account: named,
                reason: "Google ended it.",
                service: "gmail",
                sign_in_url: "https://engine.example.com/connect/start",
              })
            )
          : Effect.succeed({
              account: named,
              ...answer({ ...input, account: named }),
            });
      })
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
  const kept = withJournalScopes(state);
  const layer = Layer.mergeAll(
    functions.pipe(
      Layer.provide(
        settings.of({
          maxAttachmentMegabytes: 10,
          maxBodyChars: options.maxBodyChars ?? 20_000,
          maxMessageMegabytes: 25,
          searchLimit: 20,
        })
      ),
      // No cron here: a clock's own timer calls the sweep when it is due.
      Layer.provide(
        workflowLayer({ sweep: false, worker: "gmail" }).pipe(
          Layer.provide(quick)
        )
      )
    ),
    connect,
    gated,
    serve(
      implement(notify, (notice) =>
        Effect.suspend(() => {
          told.push(notice);
          const why = options.refusesNotice?.(told.length - 1);
          return why === undefined
            ? Effect.succeed({ chat: "own", message: "n1" })
            : Effect.fail(why);
        })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        ...FROM_HARNESS,
        state: (id, payload) => {
          if (
            Predicate.hasProperty(payload, "scope") &&
            payload.scope === "gmail.scheduled" &&
            options.isStateAway?.() === true
          ) {
            throw new Error("state is away");
          }
          return kept(id, payload);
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
    runtime: () => {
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
    /** What notify::send was given, whether or not it reached the person. */
    told,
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
