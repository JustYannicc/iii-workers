// Connect's two callers for a worker-driven sign-in. Both see the same engine state.
import { Effect, Layer } from "effect";
import { implement, serve } from "iii-effect";
import type { MemoryState } from "iii-effect";

import { functionsList, workersList } from "../src/callees.ts";
import { getAccountLive, listAccountsLive } from "../src/functions.ts";
import { reportAccountLive } from "../src/report.ts";
import { registerServiceLive } from "../src/services.ts";
import {
  stepsCancelLive,
  stepsListLive,
  stepsRenameLive,
} from "../src/steps-manage.ts";
import {
  stepsBringLive,
  stepsConfirmLive,
  stepsDropBroughtLive,
} from "../src/steps-own.ts";
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { stepsStepLive } from "../src/steps.ts";
import { stepAccountsFrom } from "../ui/src/one-flow/from-steps.ts";
import { STATE_WORDS } from "../ui/src/one-flow/status.ts";
import type { StepRow } from "../ui/src/steps.ts";
import { makeWorld } from "./harness.ts";

export const stepAccount = (service: string, account: string) =>
  stepAccounts.get(accountKey(service, account));

export const stepPage = (state: MemoryState, worker: string) =>
  serve(
    stepsStepLive,
    stepsBringLive,
    stepsConfirmLive,
    stepsDropBroughtLive,
    stepsCancelLive,
    stepsListLive,
    stepsRenameLive,
    getAccountLive,
    listAccountsLive,
    implement(functionsList, () =>
      Effect.succeed({
        functions: [
          { function_id: `${worker}::sign-in::step`, worker_name: worker },
        ],
      })
    ),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: worker, status: "connected" }] })
    )
  ).pipe(
    Layer.provideMerge(
      makeWorld({ caller: { worker: "browser:tab-1" } }, undefined, state).layer
    )
  );

export const stepWorker = (state: MemoryState, worker: string) =>
  serve(registerServiceLive, reportAccountLive).pipe(
    Layer.provideMerge(
      makeWorld({ caller: { worker } }, undefined, state).layer
    )
  );

// What the page says of a step and of each account, from its own presentation functions.
export { doThis, phaseOf } from "../ui/src/steps.ts";

export const accountStates = (row: StepRow) =>
  stepAccountsFrom(row, { now: Date.now() }).map(
    ({ status }) => status.state && STATE_WORDS[status.state]
  );
