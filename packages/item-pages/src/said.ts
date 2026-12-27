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
  const { merge, ...row } = item;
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

/** A new answer beside the last one. */
const answered = (last: Given | undefined, said: Said, isOwnLook: boolean) => {
  const before = last?.said;
  const isOther = before !== undefined && differ(said, before);
  const wasUnsettled = last?.showsUnsettled === true;
  const isUnsettled = said.whole === undefined;
  return {
    // Also when it is as it was before: a page shows that it is not known.
    isNews: isOther || last?.isOwed === true || (wasUnsettled && !isUnsettled),
    isOther,
    next: {
      isOwed: false,
      said: { rest: said.rest, whole: said.whole ?? before?.whole },
      showsUnsettled: isUnsettled && (wasUnsettled || !isOwnLook),
    } satisfies Next,
  };
};

/**
 * What to remember now, and whether it is news: another answer, an older one or none for the time being
 * (`said` is missing), or a new one after that. `isOwnLook`: it was read for no page.
 */
export const compared = (
  last: Given | undefined,
  said: Said | undefined,
  isOwnLook: boolean
) =>
  said === undefined
    ? {
        // Whoever was given nothing good yet knows how it stands.
        isNews: last?.said !== undefined && !last.isOwed,
        isOther: false,
        next: {
          isOwed: true,
          said: last?.said,
          // An older answer is the one that is shown already.
          showsUnsettled: last?.showsUnsettled === true,
        } satisfies Next,
      }
    : answered(last, said, isOwnLook);
