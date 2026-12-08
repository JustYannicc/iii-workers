---
name: firecrawl
description: >-
  Searches the web, lists and crawls whole sites, and pulls structured data out of pages through a person's Firecrawl account. Use it to find pages, take in a site, or get fields out of a page as JSON; to read one known link as text, use reader::read.
---

# firecrawl

This worker turns Firecrawl, a hosted search and scraping service, into functions. It covers what reading one link does not: finding pages by searching, listing every address of a site, reading a whole site or a part of it, and having a model pull named fields out of a page as JSON. Each call spends the person's Firecrawl credits.

Each function acts as one Firecrawl account that a person connected through `signalbox-connect` by picking its API key from the secret store; the worker holds no key. Every function takes the account's name as `account` and uses the default account when it is left out. It needs `signalbox-connect` on the same engine and one connected Firecrawl account.

## When to Use

- A person needs pages they have no links for yet, or recent news on a subject: `firecrawl::web::search`, with `read: true` to get each result's text at once.
- A person wants specific fields out of a page (prices, names, a table) in a fixed shape: `firecrawl::pages::extract` with a `prompt`, a JSON `schema`, or both.
- A person wants to know what a site contains before reading it: `firecrawl::sites::map`.
- A person wants a whole documentation site, or every page under a path, as text: `firecrawl::crawls::start`, then `firecrawl::crawls::get` until its `status` is `completed`, following `next_skip` for the rest of the pages.
- A call fails with `ServiceRefused` and HTTP 402, or a person asks what is left: `firecrawl::credits::get`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.

## Boundaries

- Reading one known link as text belongs to `reader::read`, which is free and handles PDFs, documents, video and posts too.
- It cannot connect an account. A person links a key on connect's page or names where it is kept with `connect::accounts::link`. Never ask anyone to paste a key into a chat.
- A crawl is limited by the worker's `crawl_pages_most` setting, a search with `read` by `search_read_most` and a map by `map_links_most`; asking more fails with `TooManyPages` and spends nothing. Starting and cancelling a crawl need a person's approval.
- A crawl runs at Firecrawl, not in the call: start it, then look at it later. Its pages are kept there for 24 hours.
- It does not run Firecrawl's agents, browser sessions, monitors, batch scrapes or multi-page extraction jobs.

## Functions

- `firecrawl::web::search` — web and news results for a query, each page's Markdown when asked.
- `firecrawl::pages::extract` — one page's data as JSON, shaped by a prompt or a JSON Schema.
- `firecrawl::sites::map` — the addresses of a site, from its sitemap and links, without reading them.
- `firecrawl::crawls::start`, `firecrawl::crawls::get`, `firecrawl::crawls::cancel` — start a crawl of a site, read its state and pages a part at a time, stop it.
- `firecrawl::credits::get` — credits left in the billing period.
