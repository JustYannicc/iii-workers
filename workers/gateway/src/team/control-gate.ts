import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect } from "effect";

import { delivered } from "./delivered.ts";

type Route = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * Counts the requests in progress that are no model turn, each until its
 * caller has the answer: sign-ins, administrator changes, tool uploads. They
 * hold no place in the model gate, but a sign-in's own write and a change's
 * journal row need it open. A refresh claim is refused from the start of the
 * drain all the same.
 */
export const controlGate = () => {
  const waiting = new Set<() => void>();
  let active = 0;
  const count =
    (route: Route): Route =>
    async (req, res) => {
      active += 1;
      try {
        await route(req, res);
        await delivered(res);
      } finally {
        active -= 1;
        if (active === 0) {
          for (const resume of waiting) {
            resume();
          }
        }
      }
    };
  const empty = Effect.callback<undefined>((resume) => {
    const done = () => {
      resume(Effect.undefined);
    };
    if (active === 0) {
      done();
      return;
    }
    waiting.add(done);
    return Effect.sync(() => {
      waiting.delete(done);
    });
  });
  return { count, empty };
};
