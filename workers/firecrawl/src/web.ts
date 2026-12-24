import { given } from "connect/service";
// Search, extract, map and credits: each one request through connect, its answer narrowed to
// the fields the contract stands behind.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  CreditsAnswer,
  MapAnswer,
  orNull,
  ScrapeAnswer,
  SearchAnswer,
  titleOf,
  urlOf,
} from "./answers.ts";
import { extract, getCredits, map, search } from "./contracts.ts";
import { rememberCredits } from "./credit-reading.ts";
import { atMost, FIRECRAWL_TIMEOUT_MS, MARKDOWN } from "./limits.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** Firecrawl's time filter for each `since`. */
const RECENT = {
  day: "qdr:d",
  hour: "qdr:h",
  month: "qdr:m",
  week: "qdr:w",
  year: "qdr:y",
} as const;

// Firecrawl's own default for search results per kind.
const SEARCH_RESULTS = 10;

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    if (input.read === true) {
      const kinds = input.news === true ? 2 : 1;
      yield* atMost(
        (input.limit ?? SEARCH_RESULTS) * kinds,
        "search_read_most"
      );
    }
    const answer = yield* service
      .send({
        account: input.account,
        body: given({
          country: input.country,
          excludeDomains: input.exclude_domains,
          includeDomains: input.include_domains,
          limit: input.limit,
          query: input.query,
          scrapeOptions: input.read === true ? MARKDOWN : undefined,
          sources:
            input.news === true
              ? [{ type: "web" }, { type: "news" }]
              : [{ type: "web" }],
          tbs: input.since === undefined ? undefined : RECENT[input.since],
          timeout: FIRECRAWL_TIMEOUT_MS,
        }),
        method: "POST",
        path: "/v2/search",
        reads: true,
      })
      .pipe(service.as(SearchAnswer));
    const web = (answer.data.web ?? []).map((found) => ({
      description: orNull(found.description),
      markdown: orNull(found.markdown),
      title: orNull(found.title),
      url: found.url,
    }));
    const news = (answer.data.news ?? []).map((found) => ({
      date: orNull(found.date),
      markdown: orNull(found.markdown),
      snippet: orNull(found.snippet),
      title: orNull(found.title),
      url: found.url,
    }));
    const credits = orNull(answer.creditsUsed);
    log.set({
      firecrawl: { credits_used: credits, news: news.length, web: web.length },
    });
    return { credits_used: credits, news, web };
  })
);

export const extractLive = implement(extract, (input) =>
  Effect.gen(function* extractHandler() {
    const log = yield* EvlogLogger;
    log.set({ firecrawl: { url: input.url } });
    const answer = yield* service
      .send({
        account: input.account,
        body: {
          formats: [
            given({ prompt: input.prompt, schema: input.schema, type: "json" }),
          ],
          onlyMainContent: true,
          timeout: FIRECRAWL_TIMEOUT_MS,
          url: input.url,
        },
        method: "POST",
        path: "/v2/scrape",
        reads: true,
      })
      .pipe(service.as(ScrapeAnswer));
    const { metadata } = answer.data;
    const url = urlOf(metadata) ?? input.url;
    log.set({ firecrawl: { final_url: url } });
    return {
      data: answer.data.json,
      title: titleOf(metadata),
      url,
      warning: orNull(answer.data.warning),
    };
  })
);

export const mapLive = implement(map, (input) =>
  Effect.gen(function* mapHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const limit =
      input.limit ?? Math.min(current.map_links, current.map_links_most);
    log.set({ firecrawl: { limit, url: input.url } });
    yield* atMost(limit, "map_links_most");
    const answer = yield* service
      .send({
        account: input.account,
        body: given({
          includeSubdomains: input.subdomains,
          limit,
          search: input.search,
          sitemap: input.sitemap,
          url: input.url,
        }),
        method: "POST",
        path: "/v2/map",
        reads: true,
      })
      .pipe(service.as(MapAnswer));
    const links = answer.links.map((link) => ({
      description: orNull(link.description),
      title: orNull(link.title),
      url: link.url,
    }));
    log.set({ firecrawl: { links: links.length } });
    return { links };
  })
);

export const getCreditsLive = implement(getCredits, ({ account }) =>
  Effect.gen(function* getCreditsHandler() {
    const log = yield* EvlogLogger;
    const { body, scope } = yield* service.sendForLimits({
      account,
      method: "GET",
      path: "/v2/team/credit-usage",
    });
    const { data } = yield* Effect.succeed(body).pipe(
      service.as(CreditsAnswer)
    );
    yield* rememberCredits(scope, data);
    log.set({ firecrawl: { remaining: data.remainingCredits } });
    return {
      period_end: orNull(data.billingPeriodEnd),
      period_start: orNull(data.billingPeriodStart),
      plan: orNull(data.planCredits),
      remaining: data.remainingCredits,
    };
  })
);
