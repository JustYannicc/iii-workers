// A service worker whose description names `api.secret_answers` receives key material (an
// Audible voucher) through connect::request-secret, which no observer sees. Its own SDK would still
// copy that answer into the engine's traces unless payloads are off, so such a worker imports
// `iii-effect/private` first in src/index.ts, with no opt-out line. And only connect's kit asks
// that door, after checking the switch at run time: no other worker's src/ names its contract
// (`requestSecret`) or its id. Pure, so the rules are tested without a worker on disk;
// check-worker.ts reads the workers.
import { codeOnly, commentsOut } from "./code-text.ts";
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

/** connect::request-secret's contract, as code names it. */
const CONTRACT = /\brequestSecret\b/u;
/** Its id, as a string in code. */
const ID = /(?<quote>["'`])connect::request-secret\k<quote>/u;

/**
 * Where a worker other than connect names connect::request-secret in its src/: its contract or its
 * id, outside comments. The kit (connect/service) is its one caller, and refuses a process whose
 * traces keep payloads before it asks; a worker that asked itself would skip that.
 */
export const secretDoorProblems = (
  name: string,
  sources: readonly SourceFile[]
): string[] => {
  if (name === "connect") {
    return [];
  }
  return sources.flatMap((source) =>
    CONTRACT.test(codeOnly(source.text)) || ID.test(commentsOut(source.text))
      ? [
          `${source.path} names connect::request-secret, which only connect's kit calls, after checking that the worker keeps payloads out of traces. Fix: send the request with the kit's send or download, which picks that door for a path the description names in api.secret_answers`,
        ]
      : []
  );
};
