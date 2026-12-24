import { given } from "connect/service";
// Crawls run at Firecrawl: start one, read what it has so far, stop it. A crawl is capped by the
// worker's settings before Firecrawl is asked, since every page costs a credit.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  CancelAnswer,
  CrawlAnswer,
  CrawlStarted,
  orNull,
  skipOf,
  titleOf,
  urlOf,
} from "./answers.ts";
import {
  cancelCrawl,
  crawling,
  describeCrawl,
  getCrawl,
  startCrawl,
} from "./contracts.ts";
import { atMost, MARKDOWN } from "./limits.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const crawl = (id: string) => ({
  params: { crawl: id },
  path: `/v2/crawl/{crawl}`,
});

export const startCrawlLive = implement(startCrawl, (input) =>
  Effect.gen(function* startCrawlHandler() {
    yield* requirePersonApproval(startCrawl);
    const log = yield* EvlogLogger;
    const { limit } = input;
    log.set({ firecrawl: { limit, url: input.url } });
    yield* atMost(limit, "crawl_pages_most");
    const started = yield* service
      .send({
        account: input.account,
        body: given({
          allowSubdomains: input.subdomains,
          crawlEntireDomain: input.entire_domain,
          excludePaths: input.exclude_paths,
          includePaths: input.include_paths,
          limit,
          maxDiscoveryDepth: input.depth,
          scrapeOptions: given({
            ...MARKDOWN,
            // A list turns off what it leaves out, so images stay in it.
            parsers:
              input.pdf_pages === undefined
                ? undefined
                : [{ maxPages: input.pdf_pages, type: "pdf" }, "image"],
          }),
          sitemap: input.sitemap,
          url: input.url,
        }),
        method: "POST",
        path: "/v2/crawl",
      })
      .pipe(service.as(CrawlStarted));
    log.set({ firecrawl: { crawl: started.id } });
    return { crawl_id: started.id, limit };
  })
);

export const describeCrawlLive = implementDescription(
  describeCrawl,
  crawling.line
);

export const getCrawlLive = implement(
  getCrawl,
  ({ account, after, crawl_id: id }) =>
    Effect.gen(function* getCrawlHandler() {
      const log = yield* EvlogLogger;
      log.set({ firecrawl: { crawl: id } });
      const most = (yield* settings.get).crawl_read_pages;
      const answer = yield* service
        .send({
          account,
          method: "GET",
          ...crawl(id),
          query: { skip: after },
        })
        .pipe(service.as(CrawlAnswer));
      // Firecrawl hands out up to 10 MB of Markdown at once; a caller gets a few pages at a time,
      // and the next call asks Firecrawl from right after them.
      const read = answer.data ?? [];
      const items = read.slice(0, most).map((page) => ({
        error: orNull(page.metadata?.error),
        markdown: orNull(page.markdown),
        status_code: orNull(page.metadata?.statusCode),
        title: titleOf(page.metadata),
        url: urlOf(page.metadata),
      }));
      const nextAfter =
        read.length > most ? (after ?? 0) + most : skipOf(answer.next);
      log.set({ firecrawl: { pages: items.length, status: answer.status } });
      return {
        completed: orNull(answer.completed),
        credits_used: orNull(answer.creditsUsed),
        expires_at: orNull(answer.expiresAt),
        items,
        next_after: nextAfter,
        status: answer.status,
        total: orNull(answer.total),
      };
    })
);

export const cancelCrawlLive = implement(
  cancelCrawl,
  ({ account, crawl_id: id }) =>
    Effect.gen(function* cancelCrawlHandler() {
      const log = yield* EvlogLogger;
      log.set({ firecrawl: { crawl: id } });
      const answer = yield* service
        .send({ account, method: "DELETE", ...crawl(id) })
        .pipe(service.as(CancelAnswer));
      log.set({ firecrawl: { status: answer.status } });
      return { crawl_id: id, status: answer.status };
    })
);
