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
import { accountKey, stepAccounts } from "../src/steps-records.ts";
import { stepsStepLive } from "../src/steps.ts";
import { makeWorld } from "./harness.ts";

export const stepAccount = (service: string, account: string) =>
  stepAccounts.get(accountKey(service, account));

export const stepPage = (state: MemoryState, worker: string) =>
  serve(
    stepsStepLive,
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

// The labels on the service and each account, from the page's own presentation functions.
export { accountLook, doThis, phaseOf, rowLook } from "../ui/src/steps.ts";
