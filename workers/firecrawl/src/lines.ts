// The line a person approves for a crawl: what it reads and the most it can cost.
import {
  approvalLine,
  count,
  exact,
  exactList,
  line,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

const patterns = (
  what: Said,
  given: readonly string[] | undefined
): readonly Said[] =>
  given === undefined || given.length === 0
    ? []
    : [line`${what} ${exactList(given)}`];

export const crawlLine = (input: {
  readonly account?: string | undefined;
  readonly depth?: number | undefined;
  readonly entire_domain?: boolean | undefined;
  readonly exclude_paths?: readonly string[] | undefined;
  readonly include_paths?: readonly string[] | undefined;
  readonly limit: number;
  readonly pdf_pages?: number | undefined;
  readonly sitemap?: "include" | "only" | "skip" | undefined;
  readonly subdomains?: boolean | undefined;
  readonly url: string;
}) => {
  const how: readonly Said[] = [
    ...(input.entire_domain === true ? [own("the whole site")] : []),
    ...(input.subdomains === true ? [own("subdomains too")] : []),
    ...(input.depth === undefined
      ? []
      : [line`${count(input.depth, "link")} deep`]),
    ...(input.sitemap === undefined
      ? []
      : [line`sitemap: ${own(input.sitemap)}`]),
    ...patterns(own("only"), input.include_paths),
    ...patterns(own("not"), input.exclude_paths),
  ];
  let all = nothing;
  for (const [index, each] of how.entries()) {
    all = index === 0 ? each : line`${all}; ${each}`;
  }
  const only = how.length === 0 ? nothing : line` (${all})`;
  const read =
    input.pdf_pages === undefined
      ? nothing
      : line` (at most ${input.pdf_pages} read of each)`;
  return approvalLine(
    line`Crawl ${exact(input.url)}${only}: up to ${count(input.limit, "page")}, one Firecrawl credit each, one more for each page of a PDF${read}. With auto top-up on, Firecrawl charges the card for more`,
    { account: input.account }
  );
};
