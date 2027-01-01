// What an open item's answer says, and whether that is news to whoever has it open. Pure.
import { createHash } from "node:crypto";

import type { Given, Said } from "./desk.ts";
import type { Action, ItemsFailed, Late } from "./format.ts";

/** What a page is given of an item, as far as it matters here. */
export interface Answer {
  readonly can?: readonly Action[];
  readonly item: {
    readonly host: string;
    readonly id: string;
    readonly merge?: { readonly state: string } | undefined;
    readonly scope: string;
    readonly waits_for?: string | null;
  };
  readonly late?: Late | undefined;
  readonly read_at: string;
  readonly refresh_after_ms: number;
}
const hashOf = (said: string) =>
  createHash("sha256").update(said).digest("base64url");
/** An answer without its times: the same item read again says the same. */
export const saidIn = ({
  late: _,
  read_at: __,
  refresh_after_ms: ___,
  ...all
}: Answer): Said => {
  const { can: ____, item, ...others } = all;
  const { merge, waits_for: _waitsFor, ...row } = item;
  return {
    rest: hashOf(JSON.stringify({ ...others, item: row })),
    // The service works it out anew whenever the target moves: not known is no news.
    whole: merge?.state === "unknown" ? undefined : hashOf(JSON.stringify(all)),
  };
};
/** Of what one of them does not know the other says nothing new. */
const differ = (a: Said, b: Said) =>
  a.rest !== b.rest ||
  (a.whole !== undefined && b.whole !== undefined && a.whole !== b.whole);
/** The same of why there is none. */
export const whyIn = ({ code, said }: ItemsFailed): Said => ({
  rest: hashOf(`${code} ${said}`),
  whole: "",
});

type Next = Pick<Given, "isOwed" | "said" | "showsUnsettled">;

/** What came of a read: an answer, or why there is none; nothing when that passes by itself. */
interface Came {
  /** The service gave no new answer to all of it, for a reason that passes by itself. */
  readonly isLate: boolean;
  /** It was read for no page. */
  readonly isOwnLook: boolean;
  readonly said: Said | undefined;
}

/** What to compare the next answer with. */
const nextOf = (
  last: Given | undefined,
  { isLate, isOwnLook, said }: Came
): Next => {
  const before = last?.said;
  const wasUnsettled = last?.showsUnsettled === true;
  if (said === undefined) {
    return { isOwed: isLate, said: before, showsUnsettled: wasUnsettled };
  }
  return {
    isOwed: isLate,
    // An older one is no beginning: a change may be known that it doesn't have.
    said:
      isLate && before === undefined
        ? undefined
        : { rest: said.rest, whole: said.whole ?? before?.whole },
    showsUnsettled: said.whole === undefined && (wasUnsettled || !isOwnLook),
  };
};

/**
 * What to remember now, and whether it is news: another answer, an older one or none for the time being, or
 * a new one after that. An older one can be another answer too, when a part of it was read anew. What a page
 * reads after it was told is the same answer again, so this comes to rest.
 */
export const compared = (last: Given | undefined, came: Came) => {
  const { isLate, said } = came;
  const before = last?.said;
  const next = nextOf(last, came);
  const isOther =
    said !== undefined && before !== undefined && differ(said, before);
  const wasOwed = last?.isOwed === true;
  // Whoever was given nothing good yet knows how it stands.
  const isTurned = isLate ? before !== undefined && !wasOwed : wasOwed;
  // Also when it is as it was before: a page shows that it is not known.
  const isSettled = last?.showsUnsettled === true && !next.showsUnsettled;
  return { isNews: isOther || isTurned || isSettled, isOther, next };
};
