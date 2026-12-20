// A worker's requests out of the engine carry no trace context: `layer()` from iii-effect turns
// Effect's trace headers off and the SDK's fetch patch off for every worker
// (packages/iii-effect/src/trace-headers.ts). A worker that names one of these builds its own way
// around that: turning propagation back on, forwarding baggage, setting up the SDK's telemetry or
// connecting itself, or writing the headers by hand. Pure, so the rule is tested without a worker
// on disk; check-worker.ts reads the workers.
import type { SourceFile } from "./trace-payloads.ts";

/**
 * Names that put `traceparent`, `b3` or `baggage` back on a request out, or route around `layer()`,
 * and those headers' names written as a string, as a request sets them by hand.
 */
const AROUND_THE_SEAM =
  /\b(?<name>withBaggage|TracerPropagationEnabled|fetchInstrumentationEnabled|patchGlobalFetch|initOtel|registerWorker|injectBaggage|injectTraceparent|HttpTraceContext)\b|(?<header>["'`](?:traceparent|tracestate|baggage|b3|x-b3-[a-z]+)["'`])/iu;

const isComment = (line: string) => /^\s*(?:\/\/|\/\*|\*)/u.test(line);
/** The line without a trailing `// …` comment. */
const code = (line: string) => line.replace(/(?:^|\s)\/\/.*$/u, "");

/** The problems in one worker's `src/` files. */
export const traceHeaderProblems = (files: readonly SourceFile[]): string[] =>
  files.flatMap((file) =>
    file.text.split("\n").flatMap((line, index) => {
      const found = isComment(line)
        ? undefined
        : AROUND_THE_SEAM.exec(code(line))?.groups;
      const name = found?.name ?? found?.header;
      return name === undefined
        ? []
        : [
            `${file.path}:${index + 1} names \`${name}\`, which can send trace context or a caller's baggage to the hosts the worker calls. Fix: make requests with the HttpClient the worker's layer provides and connect with \`layer()\` from iii-effect, which keep both off (packages/iii-effect/src/trace-headers.ts)`,
          ];
    })
  );
