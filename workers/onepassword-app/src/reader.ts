// The process that reads 1Password, one for each sign-in: 1Password lets a process in once the
// person unlocked it for that process, and then lets it read their whole account. So it lives as
// short as a sign-in, gives only the logins it found for that page, and answers only its parent.
import { createClient, DesktopAuth } from "@1password/sdk";
import type { Client } from "@1password/sdk";
import { Option, Schema } from "effect";
import {
  fits,
  loginOf,
  loginsOver,
  MOST_OFFERED,
  offerOf,
  pageAt,
  releasedOf,
} from "onepassword/login-provider";

import { AskSchema } from "./messages.ts";
import type { Ask, ReleaseAsk, Reply } from "./messages.ts";

/** The part of 1Password's client a sign-in needs. It has nothing that writes. */
export interface Reads {
  readonly items: Pick<Client["items"], "get" | "list">;
  readonly vaults: Pick<Client["vaults"], "list">;
}

export type Unlock = (account: string, version: string) => Promise<Reads>;

/** Through the 1Password app on this computer, which asks the person first. */
export const throughApp: Unlock = async (account, version) =>
  await createClient({
    auth: new DesktopAuth(account),
    integrationName: "iii sign-in",
    integrationVersion: version,
  });

interface Held {
  readonly reads: Reads;
  /** The vault of each login offered. No other item is ever released. */
  readonly vaultOf: ReadonlyMap<string, string>;
}

/** Why 1Password did not open. Nothing of the account was read by then, so its words name none. */
const notOpened = (words: string): Reply => ({
  detail: words.slice(0, 200),
  problem: /application not found/iu.test(words)
    ? "app_missing"
    : "not_unlocked",
});

const find = async (page: URL, reads: Reads) => {
  const items = loginsOver(reads);
  const vaults = await reads.vaults.list();
  const listed = await Promise.allSettled(
    vaults.map(async ({ id: vaultId }) => {
      const logins = await items.logins(vaultId);
      return logins
        .filter((login) => fits(login, page))
        .map(({ id, title }) => ({ id, title, vaultId }));
    })
  );
  const read = listed.flatMap((one) =>
    one.status === "fulfilled" ? [one.value] : []
  );
  if (read.length === 0 && vaults.length > 0) {
    throw new Error("no vault could be read");
  }
  const offered = await Promise.all(
    read
      .flat()
      .slice(0, MOST_OFFERED)
      .map(async ({ id, title, vaultId }) => ({
        offer: offerOf(id, title, loginOf(await items.openLogin(vaultId, id))),
        vaultId,
      }))
  );
  const held: Held = {
    reads,
    vaultOf: new Map(offered.map(({ offer, vaultId }) => [offer.id, vaultId])),
  };
  return { held, logins: offered.map(({ offer }) => offer) };
};

const release = async (
  { reads, vaultOf }: Held,
  { id, origin, parts }: ReleaseAsk
): Promise<Reply> => {
  const page = pageAt(origin);
  const vaultId = vaultOf.get(id);
  if (page === undefined || vaultId === undefined) {
    return { problem: "not_for_page" };
  }
  const item = await loginsOver(reads).openLogin(vaultId, id);
  if (!fits(item, page)) {
    return { problem: "not_for_page" };
  }
  const released = releasedOf(loginOf(item), parts, Date.now());
  return released === undefined ? { problem: "part_missing" } : { released };
};

/** Answers one sign-in's questions: the logins for its page once, then the parts of one of them. */
export const readerOver = (unlock: Unlock) => {
  let held: Held | undefined;
  return async (ask: Ask): Promise<Reply> => {
    if (ask.op === "release") {
      return held === undefined
        ? { problem: "ended" }
        : await release(held, ask).catch(() => ({ problem: "unreadable" }));
    }
    const page = pageAt(ask.origin);
    if (page === undefined || held !== undefined) {
      return { problem: "page_not_safe" };
    }
    let reads: Reads;
    try {
      reads = await unlock(ask.account, ask.version);
    } catch (error) {
      return notOpened(error instanceof Error ? error.message : "");
    }
    try {
      const found = await find(page, reads);
      ({ held } = found);
      return { logins: found.logins };
    } catch {
      return { problem: "unreadable" };
    }
  };
};

const decodeAsk = Schema.decodeUnknownOption(AskSchema);

/** Serves the parent process until it lets go. */
export const serveParent = (unlock: Unlock) => {
  const answer = readerOver(unlock);
  process.on("disconnect", () => {
    process.exit();
  });
  const reply = async (ask: Ask) => {
    process.send?.(await answer(ask));
  };
  process.on("message", (message) => {
    const ask = decodeAsk(message);
    if (Option.isSome(ask)) {
      void reply(ask.value);
    }
  });
};
