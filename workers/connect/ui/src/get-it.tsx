// Where a person gets something a sign-in asks for, under the field that asks for it: what to do
// there in the service's own words, and its https page, opened in a new tab. Connect took both at
// registration (an https page with no user in it, words with no address), and the link is drawn
// only for an https address, its host written beside it so the person sees where it goes.
import { ExternalLink } from "lucide-react";

import { QUIET } from "./look.ts";
import type { GetItRow } from "./suites.ts";

const isHttps = (url: string) =>
  URL.canParse(url) && new URL(url).protocol === "https:";

export const GetIt = ({
  from,
  has = false,
  what,
}: {
  from: GetItRow | undefined;
  /** The person has it already: the link leads to it, not to where one is made. */
  has?: boolean;
  /** What it is, for the link's words: "the key", "the app". */
  what: string;
}) => {
  if (from === undefined) {
    return null;
  }
  const link =
    from.url !== undefined && isHttps(from.url) ? from.url : undefined;
  // What to do, then where, each on a line of its own: the link is never the tail of a sentence.
  return (
    <div className="flex flex-col gap-1">
      {from.how !== undefined && <p className={QUIET}>{from.how}</p>}
      {link !== undefined && (
        <a
          className="text-foreground inline-flex w-fit items-center gap-1 text-sm font-medium underline underline-offset-4"
          href={link}
          rel="noopener noreferrer"
          target="_blank"
        >
          {has ? "Find" : "Where to get"} {what} ({new URL(link).host})
          <ExternalLink aria-hidden className="size-4" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
    </div>
  );
};
