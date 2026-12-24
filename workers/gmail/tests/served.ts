// Every function of the worker as withConnect takes it, with the settings and the state it needs.
import { Effect, Layer } from "effect";
import { memoryState } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { workflowLayer } from "../src/workflows.ts";

export const served = functions.pipe(
  Layer.provide(
    settings.of({
      dueLimit: 1000,
      eventAccounts: [],
      eventAttempts: 5,
      keepFinishedDays: 30,
      maxAttachmentMegabytes: 10,
      maxBodyChars: 20_000,
      maxMessageMegabytes: 25,
      pollSeconds: 30,
      searchLimit: 20,
    })
  ),
  Layer.provide(workflowLayer({ sweep: false, worker: "gmail" })),
  // withConnect takes functions that cannot fail to start; the workflow engine's start dies instead.
  Layer.orDie
);

/** The service's description, and a state of its own for each test. */
export const standIn = () => {
  const state = withJournalScopes(memoryState());
  const intercept: NonNullable<TestLayerOptions["intercept"]> = (
    { functionId, payload },
    proceed
  ) => {
    const answer = state(functionId, payload);
    return answer === undefined ? proceed : Effect.succeed(answer.value);
  };
  return { intercept, service: service.service };
};
