// How much the agents of one conversation made up in the addresses they opened, per site, and
// which of its chats wrote something down.
import type { Address } from "./addresses.ts";

/** What a site was told: the address and what the request carried besides. */
export const tellingOf = (
  { host, path, rest, user }: Address,
  carried: string
) => JSON.stringify([user, host, path, rest, carried]);

/**
 * Whose site an address is, roughly: the last two labels of its host, whatever the port. Text also
 * fits into the labels before them, and one owner has them all. Two owners under co.uk count as
 * one, which asks sooner, never later.
 */
export const siteOf = (host: string) => {
  const name = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1)
    : (host.split(":")[0] ?? host);
  return /^[\d.]+$|^\[/u.test(name)
    ? name
    : name.split(".").slice(-2).join(".");
};

/** A host that shows by its name that it is no public page: this machine, its network, a number. */
const PRIVATE =
  /^(?:\[.*|[^.]*|(?:.*\.)?(?:box|corp|home|home\.arpa|internal|intranet|lan|local|localhost|private|test|ts\.net)|[\d.]+)$/u;
export const isPublic = (host: string) =>
  !PRIVATE.test(host.replace(/:\d+$/u, ""));

interface Told {
  readonly characters: number;
  readonly site: string;
  /** The same thing told twice counts once. */
  readonly telling: string;
}

/** What the chats of one conversation, the ones its agent started among them, opened. */
export class Ledger {
  /** By call, so that a chat read again counts once and a refused call can be taken out. */
  readonly #told = new Map<string, Told>();
  readonly #writers = new Set<string>();

  add(call: string, told: Told): void {
    if (told.characters > 0) {
      this.#told.set(call, told);
    }
  }

  /** The call was refused: nobody was told anything. */
  drop(call: string): void {
    this.#told.delete(call);
  }

  /** Characters made up on `site`, or on every site, without what `telling` itself tells. */
  besides(telling: string, site?: string): number {
    const most = new Map<string, number>();
    for (const each of this.#told.values()) {
      if (
        each.telling !== telling &&
        (site === undefined || each.site === site)
      ) {
        most.set(
          each.telling,
          Math.max(each.characters, most.get(each.telling) ?? 0)
        );
      }
    }
    let total = 0;
    for (const characters of most.values()) {
      total += characters;
    }
    return total;
  }

  /** The agent of `session` called something that may keep what it was given. */
  wrote(session: string): void {
    this.#writers.add(session);
  }

  /** Whether the agent of any chat but `session` did. */
  isWrittenBeside(session: string): boolean {
    return this.#writers.size > (this.#writers.has(session) ? 1 : 0);
  }
}
