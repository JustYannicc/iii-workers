import {
  getAccount,
  listAccounts,
  request,
  ServiceUnavailable,
  SignInRequired,
  UnknownService,
} from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Route } from "connect/tools";
// The worker's functions on a test worker, with stand-ins for connect::request (answering as
// Gmail would) and connect::accounts::list, and the wide events kept. No engine, no connect, no
// Google.
import { Duration, Effect, Layer, ManagedRuntime, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { implement, memoryState, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker, MemoryState, TestLayerOptions } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { notify, withdraw } from "notify/contracts";
import type { Failure as NotifyFailure } from "notify/contracts";
import type { connectAccounts } from "removed-accounts/testing";

import { Within } from "../src/before-removal.ts";
import { forgetting } from "../src/forgetting.ts";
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
  /** The accounts whose agents use Google's own tools, as connect says it. */
  readonly onTools?: readonly string[];
  /** What connect says of the way at its nth answer about an account; `no_gmail`: it does not know Gmail. */
  readonly wayAt?: (
    nth: number
  ) => "no_gmail" | "tools" | "unknown" | undefined;
  /** The accounts connect lists; none unless given. */
  readonly accounts?: readonly Account[];
  readonly maxBodyChars?: number;
  readonly maxMessageMegabytes?: number;
  readonly keepFinishedDays?: number;
  /** As a worker is before the configuration worker answered it: on the defaults. */
  readonly settingsUnread?: boolean;
  /** Holds Gmail's answer to a request until this is over, as a slow Gmail does. */
  readonly holding?: (sent: Sent) => Effect.Effect<void>;
  /** connect with accounts a test renames and removes, instead of `accounts`. */
  readonly connected?: ReturnType<typeof connectAccounts>;
  /** Why a notice does not reach the person, by how many came before it; it does unless given. */
  readonly refusesNotice?: (
    before: number
  ) => typeof NotifyFailure.Type | undefined;
  /** Whether iii's state is away for the rows of the scheduled sends. */
  readonly isStateAway?: () => boolean;
  /** Milliseconds between the five notices of a mail that did not go out; 50 unless given. */
  readonly betweenNotices?: number;
  /** Milliseconds between the four tries of a scheduled send; 30 unless given. */
  readonly betweenTries?: number;
  /** How long gmail::accounts::before-removal may take, for a test that would wait it out. */
  readonly within?: Duration.Input;
  /** Whether connect finds nobody at Gmail's address for this request, so that nothing of it goes out. */
  readonly findsNobody?: (sent: Sent) => boolean;
  /** Whether connect does not know Gmail yet at this request, as right after it restarted. */
  readonly knowsNoGmail?: (sent: Sent) => boolean;
  /** Whether the account has to be signed in again, or has Gmail off: connect refuses both alike. */
  readonly isSignedOut?: () => boolean;
  /** connect::call-tool, standing in; not there unless given. */
  readonly door?: Layer.Layer<never, never, IIIWorker>;
  /** Whether that door serves connect::request too, in place of this one's. */
  readonly isDoorAll?: boolean;
  /** Which way the functions with two go; as shipped unless given. */
  readonly route?: "api" | "tools";
  /** Runs around every call the worker makes, as testLayer's own does. */
  readonly intercept?: NonNullable<TestLayerOptions["intercept"]>;
  /** What an earlier worker left in iii's state; empty unless given. */
  readonly state?: MemoryState;
}

/** The waits of the scheduled sends, short enough for a test. */
const quick = ({ betweenNotices = 50, betweenTries = 30 }: Options) =>
  Layer.succeed(Waits, {
    notices: Array.from({ length: 5 }, () => Duration.millis(betweenNotices)),
    state: Duration.millis(50),
    tries: Array.from({ length: 4 }, () => Duration.millis(betweenTries)),
  });

export const gmail = (
  answer: (sent: Sent & { readonly account: string }) => Answer,
  options: Options = {}
) => {
  const sent: Sent[] = [];
  /** How often connect was asked about an account. */
  let asked = 0;
  const events: WideEvent[] = [];
  const told: (typeof notify.input.Type)[] = [];
  /** The ids of the notices taken back. */
  const takenBack: string[] = [];
  let speaking = FROM_HARNESS.caller.worker;
  const state = options.state ?? memoryState();
  const journalState = withJournalScopes(state);
  let onScope: ((scope: string) => void) | undefined;
  const connect = serve(
    implement(request, (given) =>
      Effect.gen(function* answered() {
        const input = asSent(given);
        const named = input.account ?? "personal";
        if (options.knowsNoGmail?.(input) === true) {
          return yield* new UnknownService({ known: [], service: "gmail" });
        }
        if (options.findsNobody?.(input) === true) {
          return yield* new ServiceUnavailable({
            not_sent: true,
            reason: "Gmail did not answer: it could not be reached",
            service: "gmail",
          });
        }
        sent.push(input);
        yield* options.holding?.(input) ?? Effect.void;
        if (options.isSignedOut?.() === true) {
          return yield* new SignInRequired({
            account: named,
            reason: "Google ended it.",
            service: "gmail",
            sign_in_url: "https://engine.example.com/connect/start",
          });
        }
        return { account: named, ...answer({ ...input, account: named }) };
      })
    )
  );
  const accounts =
    options.connected?.layer ??
    serve(
      implement(getAccount, (given) =>
        Effect.gen(function* answered() {
          const name = given.account ?? "personal";
          asked += 1;
          const way =
            options.onTools?.includes(name) === true
              ? "tools"
              : options.wayAt?.(asked);
          return way === "no_gmail"
            ? yield* new UnknownService({ known: [], service: "gmail" })
            : {
                ...account(name),
                ...(way !== undefined && { agents_use: way }),
              };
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
        maxMessageMegabytes: options.maxMessageMegabytes ?? 25,
        searchLimit: 20,
      });
  const layer = Layer.mergeAll(
    Layer.mergeAll(functions, forgetting).pipe(
      Layer.provide(configured),
      Layer.provide(
        options.within === undefined
          ? Layer.empty
          : Layer.succeed(Within, options.within)
      ),
      // No cron here: a clock's own timer calls the sweep when it is due.
      Layer.provide(
        workflowLayer({ sweep: false, worker: "gmail" }).pipe(
          Layer.provideMerge(quick(options))
        )
      ),
      // As shipped is what connect/tools ships, not what this file says.
      Layer.provide(
        options.route === undefined
          ? Layer.empty
          : Layer.succeed(Route, options.route)
      )
    ),
    options.isDoorAll === true ? Layer.empty : connect,
    options.door ?? Layer.empty,
    accounts,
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
      ),
      implement(withdraw, ({ deliveryId }) =>
        Effect.sync(() => {
          takenBack.push(deliveryId);
          return { status: "withdrawn" as const };
        })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        ...(options.intercept !== undefined && {
          intercept: options.intercept,
        }),
        // Read at each call, so that a test can speak as another worker for one of them.
        caller: {
          get worker() {
            return speaking;
          },
        },
        state: (id, payload) => {
          if (Predicate.hasProperty(payload, "scope")) {
            if (
              payload.scope === "gmail.scheduled" &&
              options.isStateAway?.() === true
            ) {
              throw new Error("state is away");
            }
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
    /** Which worker the calls after this come from: the agent harness until then. */
    speakAs: (worker: string) => {
      speaking = worker;
    },
    /** What notify::withdraw was given. */
    takenBack,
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
