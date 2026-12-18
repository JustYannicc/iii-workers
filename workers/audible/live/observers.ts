// The proof's observers on connect's doors to a service: connect::request-secret, which carries a
// licence's answer and so its voucher, and connect::accounts::device, which answers the device's
// facts, must both be refused by the engine (NOT_OBSERVABLE, as connect registers them
// observable: false); connect::request, the door for every ordinary read, is the control and is
// taken. Each observer's target is a function of the proof's own, which keeps what it received,
// as JSON, for the proof to search.
import { Effect, Schema } from "effect";
import { defineFunction, implement, observe, serve } from "iii-effect";

/** The proof's worker name, whose functions the observers deliver to. */
export const PROOF_WORKER = "audible-device-proof";

const SOURCES = [
  { refused: true, source: "connect::request-secret", target: "saw-secret" },
  { refused: true, source: "connect::accounts::device", target: "saw-device" },
  { refused: false, source: "connect::request", target: "saw-request" },
] as const;

export type Source = (typeof SOURCES)[number]["source"];

/** What each observer was delivered, one JSON text per delivery. */
export const seen: Record<Source, string[]> = {
  "connect::accounts::device": [],
  "connect::request": [],
  "connect::request-secret": [],
};

const targetOf = (source: Source, target: string) =>
  defineFunction({
    description: `What an observer of ${source} received, kept by the proof.`,
    id: `${PROOF_WORKER}::${target}`,
    input: Schema.Unknown,
    output: Schema.Struct({}),
  });

const targets = SOURCES.map((each) => ({
  ...each,
  contract: targetOf(each.source, each.target),
}));

/** The observers' targets, served for as long as the proof's worker runs. */
export const observerTargets = serve(
  ...targets.map(({ contract, source }) =>
    implement(contract, (delivered) =>
      Effect.sync(() => {
        seen[source].push(JSON.stringify(delivered));
        return {};
      })
    )
  )
);

/** What the engine answered one observer: taken, or refused with its code. */
export interface Answered {
  readonly source: Source;
  readonly expected: "NOT_OBSERVABLE" | "accepted";
  readonly answered: string;
}

/**
 * Ask the engine for each observer, capturing the input, the answer and the failure of every
 * call. The observers that are taken live as long as the caller's scope.
 */
export const observeConnect = Effect.all(
  targets.map(({ contract, refused, source }) =>
    observe(
      { capture: ["input", "output", "error"], function_id: source },
      contract
    ).pipe(
      Effect.match({
        onFailure: (failure) => failure.code,
        onSuccess: () => "accepted",
      }),
      Effect.map((answered): Answered => ({
        answered,
        expected: refused ? "NOT_OBSERVABLE" : "accepted",
        source,
      }))
    )
  )
);

/** How many of `texts` hold `needle`. */
export const holding = (texts: readonly string[], needle: string) =>
  needle === "" ? 0 : texts.filter((text) => text.includes(needle)).length;
