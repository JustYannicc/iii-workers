// The worker's functions with the real program of the container (container/inside.ts) run as a
// plain process, a stand-in for the tool on its PATH, and stand-ins for connect and the gate.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { NotOwner, RequestFailure } from "connect/contracts";
import {
  AccountNotFound,
  getAccount,
  listAccounts,
  request,
} from "connect/contracts";
import { asSent } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer, Semaphore } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { Boxes, lineTo } from "../src/box.ts";
import * as functions from "../src/functions.ts";
import { Slots } from "../src/running.ts";
import { settings } from "../src/settings.ts";
import { checkToolsLive, knownLive } from "../src/trying.ts";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

/** The container's own program, in a folder of its own that goes with the scope. */
const boxes = (ready: () => boolean) =>
  Layer.succeed(Boxes, {
    open: () =>
      Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(tmpdir(), "command-line-"))),
        (home) =>
          Effect.sync(() => {
            rmSync(home, { force: true, recursive: true });
          })
      ).pipe(
        Effect.flatMap((home) =>
          lineTo(process.execPath, [here("../container/inside.ts")], {
            PATH: `${here("bin")}:${path.dirname(process.execPath)}`,
            TOOL_HOME: home,
          })
        )
      ),
    ready: Effect.sync(ready),
  });

type Answered = typeof request.output.Type;
type Failing = typeof RequestFailure.Type | NotOwner;
export interface World {
  readonly accounts?: Readonly<Record<string, readonly string[]>>;
  /** What the service answers, as text; its JSON is bytes to the worker. */
  readonly answer?: (sent: Sent) => {
    /** Whether connect says that it changed something in it. */
    readonly blanked?: true;
    readonly body: string;
    readonly headers?: Record<string, string>;
    /** Where it redirects to within the service; "older" is a connect that does not say. */
    readonly redirect?: string;
    readonly status?: number;
    readonly type?: string;
  };
  readonly caller?: string;
  /** What connect fails a request with, if it does; "never" does not answer. */
  readonly fails?: (sent: Sent) => Failing | "never" | undefined;
  readonly ready?: () => boolean;
  readonly seconds?: number;
}

const row = (service: string, account: string) => ({
  account,
  account_id: "00000000-0000-4000-8000-000000000001",
  connected_at: "2026-01-01T00:00:00.000Z",
  default: true,
  display_name: account,
  identity: { id: "1", name: "sample" },
  labels: [],
  named: true,
  scopes: [],
  service,
  services: [service],
  sign_in_url: "http://127.0.0.1:3111/connect/start",
  status: "connected" as const,
});

export const gate = new GateStandIn();

export const world = ({
  accounts = { gitlab: ["work"] },
  answer = () => ({ body: '{"username":"sample"}' }),
  caller = "harness",
  fails,
  ready = () => true,
  seconds = 20,
}: World = {}) => {
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const connect = serve(
    implement(getAccount, ({ account, service }) => {
      const there = accounts[service] ?? [];
      const found = account ?? there.at(0);
      return found !== undefined && there.includes(found)
        ? Effect.succeed(row(service, found))
        : Effect.fail(
            new AccountNotFound({
              available: there,
              service,
              sign_in_url: "http://127.0.0.1:3111/connect/start",
            })
          );
    }),
    implement(listAccounts, ({ service }) =>
      Effect.succeed({
        accounts: (accounts[service ?? ""] ?? []).map((account) =>
          row(service ?? "", account)
        ),
      })
    ),
    implement(request, (input) => {
      const one = asSent(input);
      sent.push(one);
      const failure = fails?.(one);
      if (failure === "never") {
        return Effect.never;
      }
      if (failure !== undefined) {
        return Effect.fail(failure);
      }
      const {
        blanked,
        body,
        headers = {},
        redirect = null,
        status = 200,
        type = "application/json",
      } = answer(one);
      const answered: Answered = {
        account: input.account ?? "work",
        body: Buffer.from(body).toString("base64"),
        content_type: type,
        headers,
        status,
        ...(blanked && { blanked }),
      };
      return Effect.succeed<Answered>(
        redirect === "older" ? answered : { ...answered, redirect }
      );
    })
  );
  const layer = Layer.mergeAll(
    serve(
      functions.describeRunLive,
      functions.listToolsLive,
      functions.readLive,
      functions.runLive,
      functions.toolsInUseLive,
      checkToolsLive,
      gate.consume
    ).pipe(
      Layer.provide(knownLive),
      Layer.provide(boxes(ready)),
      Layer.provide(Layer.effect(Slots, Semaphore.make(2))),
      Layer.provide(
        settings.of({
          check_hours: 6,
          longest_run_seconds: seconds,
          output_kilobytes: 64,
        })
      )
    ),
    connect
  ).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: caller },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    events,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
    sent,
  };
};
