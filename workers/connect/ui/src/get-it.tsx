// Where a person gets something a sign-in asks for, under the field that asks for it: what to do
// there in the service's own words, and its https page, opened in a new tab. Connect took both at
// registration (an https page with no user in it, words with no address), and the link is drawn
// only for an https address, its host written beside it so the person sees where it goes.
import { QUIET } from "./look.ts";
import type { GetItRow } from "./suites.ts";

const isHttps = (url: string) =>
  URL.canParse(url) && new URL(url).protocol === "https:";

export const GetIt = ({
  from,
  what,
}: {
  from: GetItRow | undefined;
  /** What it is, for the link's words: "the key", "the app". */
  what: string;
}) => {
  if (from === undefined) {
    return null;
  }
  const link =
    from.url !== undefined && isHttps(from.url) ? from.url : undefined;
  return (
    <p className={QUIET}>
      {from.how}
      {from.how !== undefined && link !== undefined && " "}
      {link !== undefined && (
        <a
          className="text-foreground underline underline-offset-4"
          href={link}
          rel="noopener noreferrer"
          target="_blank"
        >
          Where to get {what} ({new URL(link).host})
        </a>
      )}
    </p>
  );
};
