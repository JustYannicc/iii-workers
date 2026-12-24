import { withConnect } from "connect/testing";
import type { Answer, Sent, StandInOptions } from "connect/testing";
// The worker's functions on a test worker, with a stand-in for connect that answers as Grafana
// would, by path. No engine, no connect, no Grafana.
import { Layer } from "effect";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { functions } from "../src/functions.ts";
import { grafana as description } from "../src/service.ts";
import { settings } from "../src/settings.ts";

export const defaults = {
  longestSilenceHours: 24,
  queryRows: 2,
  silenceAuthor: "an agent",
};

const STAND_IN: StandInOptions = { service: description.service };

/** The worker with every request answered by one function, and who calls it. */
export const answering = (
  answer: (sent: Sent) => Answer,
  {
    caller,
    changed = {},
    others,
  }: {
    readonly caller?: string;
    /** Settings other than the defaults. */
    readonly changed?: Partial<typeof defaults>;
    /** Stand-ins for other workers' functions, such as the gate's. */
    readonly others?: Layer.Layer<never, never, IIIWorker>;
  } = {},
  /** What the stand-in for connect knows, in place of the service. */
  known: StandInOptions = STAND_IN
) => {
  const served = serve(...functions).pipe(
    Layer.provide(settings.of({ ...defaults, ...changed }))
  );
  return withConnect(
    others === undefined ? served : Layer.mergeAll(served, others),
    answer,
    caller === undefined ? known : { ...known, caller: { worker: caller } }
  );
};

/** Serve every function; `answers` maps "METHOD /path" to Grafana's answer. */
export const grafana = (
  answers: Readonly<Record<string, Answer>>,
  options: Parameters<typeof answering>[1] = {},
  known?: StandInOptions
) =>
  answering(
    (sent) =>
      answers[`${sent.method} ${sent.path}`] ?? {
        body: { message: `no stand-in for ${sent.method} ${sent.path}` },
        status: 404,
      },
    options,
    known
  );

export const ok = (body: unknown): Answer => ({ body, status: 200 });
