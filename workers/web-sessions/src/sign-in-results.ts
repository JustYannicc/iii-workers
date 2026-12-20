// Two tabs can finish between reads of the same account. Keep their outcomes separate
// from its current state, without storing browser ids or changing the saved account.
import { Clock, Context, Effect, Layer } from "effect";

import type { Why } from "./contracts.ts";
import { accountKey } from "./records.ts";
import type { Account } from "./records.ts";

interface Outcome {
  readonly id: string;
  readonly state: "connected" | "needs_person";
  readonly why?: Why;
}

const make = () => {
  const recent = new Map<
    string,
    { key: string; result: Outcome; until: number }
  >();
  const tidy = (now: number) => {
    for (const [id, entry] of recent) {
      if (entry.until <= now || recent.size > 2000) {
        recent.delete(id);
      }
    }
  };
  return {
    finish: (id: string) => (saved: Account) =>
      Effect.gen(function* finish() {
        if (saved.state === "signing_in") {
          return;
        }
        const now = yield* Clock.currentTimeMillis;
        const result = { id, state: saved.state };
        recent.set(id, {
          key: accountKey(saved.site, saved.account),
          result:
            saved.why === undefined ? result : { ...result, why: saved.why },
          until: now + 10 * 60_000,
        });
        tidy(now);
      }),
    byAccount: Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        tidy(now);
        const answers = new Map<string, Outcome[]>();
        for (const { key, result } of recent.values()) {
          const results = answers.get(key) ?? [];
          results.push(result);
          answers.set(key, results);
        }
        return answers;
      })
    ),
    forget: (key: string) =>
      Effect.sync(() => {
        for (const [id, entry] of recent) {
          if (entry.key === key) {
            recent.delete(id);
          }
        }
      }),
  };
};

export class SignInResults extends Context.Service<
  SignInResults,
  ReturnType<typeof make>
>()("web-sessions/SignInResults") {}
export const signInResultsLayer = Layer.sync(SignInResults, make);
