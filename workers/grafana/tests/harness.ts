import { withConnect } from "connect/testing";
import type { Answer, Sent, StandInOptions } from "connect/testing";
// The worker's functions on a test worker, with a stand-in for connect that answers as Grafana
// would, by path. No engine, no connect, no Grafana.
import { Layer } from "effect";
import { serve } from "iii-effect";

import { functions } from "../src/functions.ts";
import { grafana as description } from "../src/service.ts";
import { settings } from "../src/settings.ts";

export const defaults = {
  longestSilenceHours: 24,
  queryRows: 2,
  silenceAuthor: "an agent",
};

/** Serve every function; `answers` maps "METHOD /path" to Grafana's answer. */
export const grafana = (
  answers: Readonly<Record<string, Answer>>,
  changed: Partial<typeof defaults> = {},
  options?: StandInOptions
) =>
  withConnect(
    serve(...functions).pipe(
      Layer.provide(settings.of({ ...defaults, ...changed }))
    ),
    (sent: Sent) =>
      answers[`${sent.method} ${sent.path}`] ?? {
        body: { message: `no stand-in for ${sent.method} ${sent.path}` },
        status: 404,
      },
    options ?? { service: description.service }
  );

export const ok = (body: unknown): Answer => ({ body, status: 200 });
