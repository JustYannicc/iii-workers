// Two tabs can finish between reads of the same account. Keep their outcomes separate
// from its current state, without storing browser ids or changing the saved account.
import { Clock, Context, Effect, Layer } from "effect";

import type { Why } from "./contracts.ts";
import { accountKey, activeSignIn } from "./records.ts";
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
    byAccount: (accounts: readonly Account[]) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          tidy(now);
          const answers = new Map<string, Outcome[]>();
          for (const { key, result } of recent.values()) {
            const results = answers.get(key) ?? [];
            results.push(result);
            answers.set(key, results);
          }
          // A restart loses the live tab but keeps its id alongside the saved check.
          // A list read racing a finish must keep the real outcome when it exists.
          for (const row of accounts) {
            if (
              row.state !== "connected" ||
              row.attempt === undefined ||
              activeSignIn(row) ||
              recent.has(row.attempt)
            ) {
              continue;
            }
            const key = accountKey(row.site, row.account);
            const results = answers.get(key) ?? [];
            results.push({
              id: row.attempt,
              state: "needs_person",
              why: "sign_in_incomplete",
            });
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
