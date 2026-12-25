// What a person let one chat do past the usual limits. Only what this worker itself stopped for a
// person counts: an address that merely ran, because no rule looked at it then, was no yes.
import type { Address } from "./addresses.ts";
import { siteOf } from "./ledger.ts";
import type { Ledger } from "./ledger.ts";

/** What stopped an address: `all` when it was the limit for every site together. */
type Held = "all" | "site";

export class Consent {
  readonly #held = new Map<string, Held>();
  /** Per host, how much may be made up on its site before the person is asked again. */
  readonly #hosts = new Map<string, number>();
  #all = 0;

  /** This worker stopped it for a person. */
  hold(telling: string, by: Held): void {
    this.#held.set(telling, by);
  }

  /**
   * The chat is read again from its start, runs from before the hold among them: what waits is
   * asked about once more.
   */
  forgetHeld(): void {
    this.#held.clear();
  }

  /** It was refused, so a later run of it says nothing of a person. */
  refused(telling: string): void {
    this.#held.delete(telling);
  }

  /** It ran. If it had been stopped, a person let it: so many characters more from here. */
  ran(
    { host }: Address,
    telling: string,
    {
      inAll,
      ledger,
      onSite,
      size,
    }: { inAll: number; ledger: Ledger; onSite: number; size: number }
  ): void {
    const held = this.#held.get(telling);
    this.#held.delete(telling);
    if (held === "all") {
      this.#all = ledger.besides(telling) + size + inAll;
    }
    // A yes to going on is one to this site too.
    if (held !== undefined) {
      this.#hosts.set(
        host,
        ledger.besides(telling, siteOf(host)) + size + onSite
      );
    }
  }

  isAllowed({ host }: Address): boolean {
    return this.#hosts.has(host);
  }

  /** How much may be made up on this address's site: `usual`, or more after a yes. */
  forSite({ host }: Address, usual: number): number {
    return Math.max(usual, this.#hosts.get(host) ?? 0);
  }

  /** How much may be made up on all sites together: `usual`, or more after a yes to going on. */
  forAll(usual: number): number {
    return Math.max(usual, this.#all);
  }
}
