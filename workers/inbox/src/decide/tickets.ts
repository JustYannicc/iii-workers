// One random token per showing of a held call, good for one answer. It carries what the page showed,
// so an answer is about that and nothing newer. A second post of it (a double tap, a reload) is told
// what became of the first. Kept in memory: after a restart the person opens the link again.
import { randomBytes } from "node:crypto";

import type { Deferred } from "effect";

import type { Page } from "./document.ts";
import type { HeldCall } from "./gate.ts";

const TOKEN_BYTES = 24;
export const LASTS_MS = 10 * 60_000;
const MOST = 100;

export interface Ticket {
  readonly held: HeldCall;
  /** Whether the page offered Allow for it. */
  readonly mayAllow: boolean;
  /** Whether it also offered Allow for the rest of the chat. */
  readonly mayAlways: boolean;
}

/** A showing, and what its one answer led to once that was given. */
interface Showing extends Ticket {
  readonly until: number;
  answered: Deferred.Deferred<Page> | undefined;
}

export class Tickets {
  private readonly open = new Map<string, Showing>();

  issue(ticket: Ticket, now: number) {
    for (const [token, { until }] of this.open) {
      if (until <= now || this.open.size >= MOST) {
        this.open.delete(token);
      }
    }
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    this.open.set(token, {
      ...ticket,
      answered: undefined,
      until: now + LASTS_MS,
    });
    return token;
  }

  /** The showing this token stands for; undefined when unknown or expired. */
  shownAs(token: string, now: number): Showing | undefined {
    const found = this.open.get(token);
    return found !== undefined && found.until > now ? found : undefined;
  }
}
