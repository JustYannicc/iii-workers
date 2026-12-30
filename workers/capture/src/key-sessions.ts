// What a device carries after it proved its key: a bearer for fifteen minutes, in memory only.
// After a restart a device signs in again.
import { createHash, randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { KeyList } from "./key-list.ts";

const SESSION_MS = 15 * 60_000;
/** Bearers of one device at once. The oldest goes first. */
const SESSIONS_MAX = 8;
/** How often running transfers ask whether their device was taken off. */
const LOOK_MS = 1000;
export const BEARER = "cap_";

const digestOf = (bearer: string) =>
  createHash("sha256").update(bearer).digest("base64url");

export const makeSessions = (list: Pick<KeyList, "isIn">) => {
  /** By the bearer's digest, oldest first. */
  const sessions = new Map<
    string,
    { readonly endsAt: number; readonly nr: number }
  >();
  const running = new Map<ServerResponse, number>();
  let look: NodeJS.Timeout | undefined;

  const forget = (
    gone: (session: { endsAt: number; nr: number }) => boolean
  ) => {
    for (const [digest, session] of sessions) {
      if (gone(session)) {
        sessions.delete(digest);
      }
    }
  };

  const mayStay = (nr: number) => {
    try {
      return list.isIn(nr);
    } catch {
      // Without the list nobody can say that it may. The device tries again.
      return false;
    }
  };

  const endTakenBack = () => {
    for (const nr of new Set(running.values())) {
      if (!mayStay(nr)) {
        forget((session) => session.nr === nr);
        for (const [res, whose] of running) {
          if (whose === nr) {
            res.destroy();
          }
        }
      }
    }
  };

  return {
    /** A new bearer for this device. */
    begin: (nr: number, now: number) => {
      forget((session) => session.endsAt <= now);
      const own = [...sessions].filter(([, session]) => session.nr === nr);
      for (const [digest] of own.slice(
        0,
        Math.max(0, own.length - SESSIONS_MAX + 1)
      )) {
        sessions.delete(digest);
      }
      const bearer = `${BEARER}${randomBytes(32).toString("base64url")}`;
      const endsAt = now + SESSION_MS;
      sessions.set(digestOf(bearer), { endsAt, nr });
      return { bearer, endsAt };
    },
    /** End `res` as soon as its device is taken off. A bearer that runs out ends nothing. */
    hold: (res: ServerResponse, nr: number) => {
      running.set(res, nr);
      look ??= setInterval(endTakenBack, LOOK_MS).unref();
      res.once("close", () => {
        running.delete(res);
        if (running.size === 0) {
          clearInterval(look);
          look = undefined;
        }
      });
    },
    /** Whose bearer this is, if it is still good and the device still on the list. */
    whose: (bearer: string, now: number) => {
      const session = sessions.get(digestOf(bearer));
      return session !== undefined &&
        session.endsAt > now &&
        list.isIn(session.nr)
        ? session.nr
        : undefined;
    },
  };
};
