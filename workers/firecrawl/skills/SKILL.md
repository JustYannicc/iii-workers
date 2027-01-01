---
name: firecrawl
description: >-
  Searches the web, lists and crawls whole sites, and pulls structured data out of pages through a person's Firecrawl account. Use it to find pages, take in a site, or get fields out of a page as JSON; to read one known link, use web::fetch with format markdown, or reader::read as the reader's skill says.
---

# firecrawl

This worker turns Firecrawl, a hosted search and scraping service, into functions. It covers what reading one link does not: finding pages by searching, listing every address of a site, reading a whole site or a part of it, and having a model pull named fields out of a page as JSON. Search, extraction, mapping and crawling spend Firecrawl credits.

Each function acts as one Firecrawl account that a person connected through `connect`. The worker holds no key. Every function takes the account's name as `account` and uses the default account when it is left out. It needs `connect` on the same engine and one connected Firecrawl account.

## When to Use

- A person needs pages they have no links for yet, or recent news on a subject: `firecrawl::search`, with `read: true` to get each result's text at once.
- A person wants specific fields out of a page (prices, names, a table) in a fixed shape: `firecrawl::extract-json` with a `prompt`, a JSON `schema`, or both.
- A person wants to know what a site contains before reading it: `firecrawl::map`, which gives titles and descriptions and orders by a search. Where the addresses alone are enough, `browser::map` lists up to 5000 of them on the engine's own machine and costs no credits.
- A person wants a whole documentation site, or every page under a path, as text: `firecrawl::crawl` with the most pages it may take (`limit`), which the person approves since each costs a credit, and a PDF one more for each of its pages (`pdf_pages` caps how many are read of each), then `firecrawl::crawl::items` until its `status` is `completed`, passing `next_after` as `after` for the rest of the pages. For a small crawl on the engine's own machine, `browser::crawl` costs no credits.
- Use `firecrawl::credits` after HTTP 402, to read the balance or to check a saved key without spending credits. A successful read confirms the selected account's key even at zero credits.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.

## Boundaries

A full search may have more matches. Check `more.web` and `more.news` separately. A map sets `more` when its link limit is reached.

- Reading one known link belongs to `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead), which runs on the engine for free; rendering a page and acting on it belongs to `browser`.
- It cannot connect an account. A person links a key on the Connections page in iii's console. Never ask anyone to paste a key into a chat.
- A crawl is limited by the worker's `crawl_pages_most` setting, a search with `read` by `search_read_most` and a map by `map_links_most`; asking more fails with `TooManyPages` and spends nothing. Starting a crawl needs a person's approval; cancelling one does not.
- A crawl runs at Firecrawl, not in the call: start it, then look at it later. Its pages are kept there for 24 hours.
- It does not run Firecrawl's agents, browser sessions, monitors, batch scrapes or multi-page extraction jobs.

## Functions

- `firecrawl::search` — web and news results for a query, each page's Markdown when asked.
- `firecrawl::extract-json` — one page's data as JSON, shaped by a prompt or a JSON Schema.
- `firecrawl::map` — the addresses of a site, from its sitemap and links, without reading them.
- `firecrawl::crawl`, `firecrawl::crawl::items`, `firecrawl::crawl::cancel` — start a crawl of a site, read its state and pages a part at a time, stop it.
- `firecrawl::credits` — credits left in the billing period.
