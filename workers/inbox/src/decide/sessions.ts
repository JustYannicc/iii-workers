// Who has shown themselves with a passkey a moment ago. A session shows what waits and may deny;
// each Allow asks for the passkey again. Kept in memory, so a restart ends them all.
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { isKept } from "./passkeys.ts";

const TOKEN_BYTES = 32;
export const SESSION_MS = 15 * 60_000;
const MOST = 50;
/** A browser takes this name only from this very host, over HTTPS, for every path. */
const COOKIE = "__Host-inbox";

export class Sessions {
  private readonly open = new Map<
    string,
    { readonly passkey: string; readonly until: number }
  >();

  /** Opens one and answers the header that hands it to the browser. */
  start(passkey: string, now: number) {
    for (const [token, { until }] of this.open) {
      if (until <= now || this.open.size >= MOST) {
        this.open.delete(token);
      }
    }
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    this.open.set(token, { passkey, until: now + SESSION_MS });
    return `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_MS / 1000}; Secure; HttpOnly; SameSite=Strict`;
  }

  /** Whether the request belongs to one whose passkey still counts. */
  isOpen(
    request: Pick<IncomingMessage, "headers">,
    folder: string,
    now: number
  ) {
    const given = (request.headers.cookie ?? "")
      .split(";")
      .map((each) => each.trim())
      .filter((each) => each.startsWith(`${COOKIE}=`));
    const found =
      given.length === 1
        ? this.open.get(given[0]?.slice(COOKIE.length + 1) ?? "")
        : undefined;
    return (
      found !== undefined && found.until > now && isKept(folder, found.passkey)
    );
  }
}
