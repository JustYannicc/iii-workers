// Values that count once and not for long, such as a challenge to sign. In memory: after a restart
// the person opens the page again.
import { randomBytes } from "node:crypto";

const TOKEN_BYTES = 24;
const LASTS_MS = 5 * 60_000;
const MOST = 200;

export class Once<Value> {
  private readonly open = new Map<
    string,
    { readonly until: number; readonly value: Value }
  >();

  issue(value: Value, now: number) {
    for (const [token, { until }] of this.open) {
      if (until <= now || this.open.size >= MOST) {
        this.open.delete(token);
      }
    }
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    this.open.set(token, { until: now + LASTS_MS, value });
    return token;
  }

  /** The value, for the first who asks in time. */
  take(token: string, now: number): Value | undefined {
    const found = this.open.get(token);
    this.open.delete(token);
    return found !== undefined && found.until > now ? found.value : undefined;
  }
}
