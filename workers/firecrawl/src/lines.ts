// The line a person approves for a crawl: what it reads and the most it can cost.
import {
  approvalLine,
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
  given === undefined ? [] : [line`${what} ${exactList(given)}`];

export const crawlLine = (input: {
  readonly account?: string | undefined;
  readonly depth?: number | undefined;
  readonly entire_domain?: boolean | undefined;
  readonly exclude_paths?: readonly string[] | undefined;
  readonly include_paths?: readonly string[] | undefined;
  readonly limit: number;
  readonly sitemap?: "include" | "only" | "skip" | undefined;
  readonly subdomains?: boolean | undefined;
  readonly url: string;
}) => {
  const how: readonly Said[] = [
    ...(input.entire_domain === true ? [own("the whole site")] : []),
    ...(input.subdomains === true ? [own("subdomains too")] : []),
    ...(input.depth === undefined ? [] : [line`${input.depth} links deep`]),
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
  return approvalLine(
    line`Crawl ${exact(input.url)}${only}: up to ${input.limit} pages, one Firecrawl credit each. With auto top-up on, Firecrawl charges the card for more credits`,
    { account: input.account }
  );
};
