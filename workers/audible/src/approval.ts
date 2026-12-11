// What spends a person's money or gives a book back runs only on that person's decision about
// exactly this call: recorded for these arguments, shown to them in words, used once, and refused
// when anything changed since. The rules answering continue is not that: a standing rule or a
// permissive mode answers continue without anyone looking. So the handler asks `Approvals` itself,
// after the guard and before anything is sent.
//
// One shared helper is to record and consume such decisions for every worker, on stock
// approval-gate. Until it is on the engine, nothing is approved: `noApprovals` refuses every call,
// saying what would have happened, and the worker buys nothing. Tests stand in a recorded
// decision to prove the rest of the path.
import { Context, Effect, Layer } from "effect";

import { NotApproved } from "./contracts/purchase.ts";

export { NotApproved } from "./contracts/purchase.ts";

/** One call to approve: the function, its exact arguments, and what it does in words. */
export interface Request {
  readonly function: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly words: string;
}

export class Approvals extends Context.Service<
  Approvals,
  {
    /** Succeeds once for a person's recorded allow of exactly this request, then never again. */
    readonly consume: (request: Request) => Effect.Effect<void, NotApproved>;
  }
>()("audible/Approvals") {}

/** Until the shared helper exists on the engine: no call is approved. */
export const noApprovals = Layer.succeed(Approvals, {
  consume: (request) =>
    Effect.fail(
      new NotApproved({
        reason:
          "a person's approval of exactly this call cannot be recorded on this engine yet, and the rules allowing it is not enough.",
        words: request.words,
      })
    ),
});

/** Ask for the person's decision on this call. */
export const approved = (request: Request) =>
  Effect.gen(function* asking() {
    const approvals = yield* Approvals;
    yield* approvals.consume(request);
  });
