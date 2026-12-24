// What a sign-in signs. Each pass says itself when it ends and carries this process's own mark, so nothing
// is kept for one that is only shown: whoever loads the page many times can't push out another's. One that
// let somebody in is remembered until it ends, and lets nobody in again. After a restart none counts.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const SECRET_BYTES = 32;
const PASS_BYTES = 16;
const LASTS_MS = 5 * 60_000;
const PASS = /^(?<said>(?<until>\d{1,15})\.[\w-]{22})\.(?<mark>[\w-]{43})$/u;

export class Passes {
  private readonly secret = randomBytes(SECRET_BYTES);
  private readonly used = new Map<string, number>();

  issue(now: number) {
    const said = `${now + LASTS_MS}.${randomBytes(PASS_BYTES).toString("base64url")}`;
    return `${said}.${this.markOf(said).toString("base64url")}`;
  }

  /** What the device signs for this pass; undefined when it is not one of ours, over or used. */
  challengeFor(pass: string, now: number) {
    const { mark = "", said = "", until = "0" } = PASS.exec(pass)?.groups ?? {};
    const given = Buffer.from(mark, "base64url");
    const own = this.markOf(said);
    return given.length === own.length &&
      timingSafeEqual(given, own) &&
      Number(until) > now &&
      !this.used.has(said)
      ? createHash("sha256").update(pass).digest("base64url")
      : undefined;
  }

  /** Uses it up. Only the first of several gets true. */
  spend(pass: string, now: number) {
    if (this.challengeFor(pass, now) === undefined) {
      return false;
    }
    for (const [said, until] of this.used) {
      if (until <= now) {
        this.used.delete(said);
      }
    }
    const { said = "", until = "0" } = PASS.exec(pass)?.groups ?? {};
    this.used.set(said, Number(until));
    return true;
  }

  private markOf(said: string) {
    return createHmac("sha256", this.secret).update(said).digest();
  }
}
