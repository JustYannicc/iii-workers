// One-time tokens for a page of connect's own that acts on a person's word: made when the page is
// shown, bound to the login it was shown to, and needed by its answer. So an answer comes only from
// whoever could read the page, never from a request sent blind. Kept in this process's memory and
// not in the state worker, which any worker on the engine can read: a restart asks for a reload.
import { randomBytes } from "node:crypto";

import { Clock, Effect } from "effect";

import { settings } from "./settings.ts";

const MOST_IN_ALL = 50;

/** The tokens of one page. */
export const pageTokens = () => {
  const live = new Map<string, { expires: number; login: string }>();
  const isLive = (token: string, login: string, at: number) => {
    const found = live.get(token);
    return found !== undefined && found.login === login && found.expires >= at;
  };
  return {
    /** A new token for `login`, good for as long as a sign-in is (sign_in_minutes). */
    give: Effect.fn("connect.pageToken")(function* give(login: string) {
      const { sign_in_minutes: minutes } = yield* settings.get;
      const at = yield* Clock.currentTimeMillis;
      for (const [token, { expires }] of live) {
        if (expires < at || live.size >= MOST_IN_ALL) {
          live.delete(token);
        }
      }
      const token = randomBytes(24).toString("base64url");
      live.set(token, { expires: at + minutes * 60_000, login });
      return token;
    }),
    /** Whether `token` was given to `login` and is unused; it stays. */
    holds: (token: string, login: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => isLive(token, login, at))
      ),
    /** The same, and the token is used up: of two answers with one token, one finds it. */
    take: (token: string, login: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => isLive(token, login, at) && live.delete(token))
      ),
  };
};
