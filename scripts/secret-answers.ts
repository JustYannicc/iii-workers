// A service worker whose description names `api.secret_answers` receives key material (an
// Audible voucher) through connect::request-secret, which no observer sees. Its own SDK would still
// copy that answer into the engine's traces unless payloads are off, so such a worker imports
// `iii-effect/private` first in src/index.ts, with no opt-out line. Pure, so the rule is tested
// without a worker on disk; check-worker.ts reads the workers.
import { helperFirst, optOutReason } from "./trace-payloads.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** The description field, as a key in a worker's source. */
const DECLARES = /\bsecret_answers\s*:/u;

/** What breaks the rule in one worker: its own source files and its src/index.ts. */
export const secretAnswerProblems = (
  name: string,
  sources: readonly SourceFile[],
  entry: string
): string[] => {
  // Connect defines the field; a service worker declares it.
  if (name === "connect") {
    return [];
  }
  const declaring = sources.find((source) => DECLARES.test(source.text));
  if (declaring === undefined) {
    return [];
  }
  return helperFirst(entry) && optOutReason(entry) === undefined
    ? []
    : [
        `${declaring.path} names api.secret_answers, whose answers hold key material the engine's traces would keep. Fix: make import "iii-effect/private"; the first line of src/index.ts, with no opt-out`,
      ];
};
