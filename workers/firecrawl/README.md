# firecrawl

[Firecrawl](https://firecrawl.dev) as functions on the engine: search the web, list or crawl a whole site, and have a model pull structured data out of a page, for any Firecrawl key connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no key. It tells connect how Firecrawl is reached and sends every request through `connect::request`, which adds the account's key.

The Connections page shows the balance Firecrawl last said and when it was checked. Connect reads it from the answer of that call and of its own check of the key (`api.limits` in `src/service.ts`), and never asks for it alone. The included allowance excludes additional credits, so the page never subtracts the balance to estimate usage. The billing period end is shown only when reported.

## Install

```sh
iii call compose::add worker=firecrawl worker=connect
```

## Quickstart

With a Firecrawl key connected ([below](#connect-an-account)):

```sh
iii call firecrawl::search query="iii engine workers" limit=5
# { "web": [{ "url": "…", "title": "…", "description": "…", "markdown": null }, …], "news": [], "credits_used": … }

iii call firecrawl::crawl url=https://iii.dev/docs limit=20
# NeedsPersonApproval, reason not_through_harness: a crawl spends credits, so it runs only when an agent
# asks and the person approves it in iii's console. It then answers { "crawl_id": "…", "limit": 20 }.

iii call firecrawl::crawl::items crawl_id=<crawl_id>
# { "status": "scraping", "completed": 7, "total": 9, "items": [ … ], "next_after": 7, "credits_used": …, "expires_at": "…" }
```

## Configuration

| Setting | Default | What it changes |
| --- | --- | --- |
| `crawl_pages_most` | `1000` | The most any crawl may ask for; more is refused with `TooManyPages` before Firecrawl is called |
| `search_read_most` | `20` | The most results a search with `read: true` may fetch, web and news together; more is refused with `TooManyPages` |
| `map_links` | `500` | Links a map returns when the caller gives no `limit`, or `map_links_most` if that is lower |
| `map_links_most` | `5000` | The most links any map may ask for; more is refused with `TooManyPages` |
| `crawl_read_pages` | `20` | Pages `firecrawl::crawl::items` returns per call; `next_after` points at the rest |

Change them while the worker runs: `iii call configuration::set id=default-firecrawl value='{"crawl_pages_most":200}'`.

### Connect an account

Open **Connections** in iii's console. Select **Firecrawl**, paste the API key in the key field and press **Connect Firecrawl**. Keep the API key out of chat and commands.

Connect tries the key as you paste it by reading the team's [credit usage](https://docs.firecrawl.dev/api-reference/endpoint/credit-usage), which spends no credits, and keeps only a key Firecrawl accepts. It reads it again every few hours, and with **Check now** on the account's row. A balance of zero is still a working key. A 401 asks you to link a new key (`SignInRequired`). A 402 or 403 keeps the key and says what Firecrawl answered.

## Where it sits among iii's workers

iii's stock [`web`](https://github.com/iii-hq/workers/tree/main/web) and [`browser`](https://github.com/iii-hq/workers/tree/main/browser) workers fetch and render pages: `web::fetch` is a general HTTP client, and `browser` adds JavaScript rendering, a stealth tier and a breadth-first `browser::crawl`. Neither has a place for a hosted service that reads and crawls pages for you (`browser`'s compat mode can render one page in a remote browser, below, but that browser is still driven from the engine), so Firecrawl is a worker of its own beside them, as the registry's [`tabstack`](https://iii.dev/registry) is for Tabstack's hosted browsing. Its names follow theirs: `firecrawl::crawl` and `firecrawl::crawl::items` page like `browser::crawl` and `browser::crawl::items` (`after`, `next_after`), and `firecrawl::extract-json` is named like `tabstack::extract-json`.

Reading one known link is `web::fetch` or [`reader::read`](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader), which turns pages, PDFs, documents, video and posts into Markdown on the engine, for free. This worker covers what they do not:

| Need | Function |
| --- | --- |
| Find pages you do not have links for yet | `firecrawl::search` |
| Every address of a site, without reading them | `firecrawl::map` |
| A whole site, or a part of it, as Markdown | `firecrawl::crawl`, `firecrawl::crawl::items` |
| Fields out of a page (a price, a list of people, a table) as JSON | `firecrawl::extract-json` |
| How many credits are left | `firecrawl::credits` |

`browser::crawl` crawls too, for free. What `firecrawl::crawl` adds over it, from `browser`'s source (`c5c9e5b`):

- **Where the work runs.** `browser::crawl` fetches every page from the engine's host, with its address, its CPU and its bandwidth. In `security_mode: compat` (Tier-1 Linux builds only) it can send its requests through a `proxy`, but it passes no `cdp_url` to its browser fetcher (`crawl::fetch_payload`), so it never renders in a remote browser; only `browser::dynamic-fetch`, `browser::stealthy-fetch` and scraping sessions take one, per call, in compat mode. `firecrawl::crawl` runs entirely at Firecrawl, behind its addresses and its handling of bot checks.
- **What it finds.** `browser::crawl` follows links breadth-first from the start, limited to domains and depth (20 pages and depth 2 unless asked). `firecrawl::crawl` also reads the sitemap, filters paths by pattern, and can take the whole domain.
- **How long it lasts.** `browser::crawl` holds the call until the crawl ends and keeps its pages in the worker's memory: the last 32 crawls, for an hour, 32 MiB each, gone on a restart. `firecrawl::crawl` returns at once and Firecrawl keeps the pages for 24 hours.

For a few pages of a site that does not fight back, `browser::crawl` is the cheaper choice.

## Functions

Every function takes `account`, the name of a connected Firecrawl account, and uses the default account without it.

| Function | Does | Changes |
| --- | --- | --- |
| `firecrawl::search` | Web results, and news with `news: true`; each page's Markdown with `read: true` | Nothing; costs credits, one per result read |
| `firecrawl::extract-json` | One page's data as JSON, following a `prompt`, a JSON `schema`, or both | Nothing; costs credits |
| `firecrawl::map` | A site's addresses, with titles where known | Nothing; costs a credit |
| `firecrawl::crawl` | Starts a crawl and returns its `crawl_id`; `pdf_pages` caps how many pages are read of each PDF | Starts a job that spends a credit per page, and one more for each page of a PDF; asks the person |
| `firecrawl::crawl::items` | The crawl's state and its pages so far, a few at a time (`after`, `next_after`) | Nothing |
| `firecrawl::crawl::cancel` | Stops a crawl | Stops a job |
| `firecrawl::credits` | Credits left in this billing period | Nothing |

```sh
pnpm --filter connect dev
pnpm --filter firecrawl dev
pnpm call firecrawl::search '{"query":"iii engine workers","limit":5}'
pnpm call firecrawl::extract-json '{"url":"https://iii.dev","prompt":"The product name and its one-line pitch"}'
pnpm call firecrawl::crawl::items '{"crawl_id":"…"}'
```

A crawl finishes at Firecrawl in its own time; `firecrawl::crawl::items` says `scraping` until it is `completed`, `failed` or `cancelled`. Firecrawl keeps its pages for 24 hours.

A search or an extract gives Firecrawl 25 seconds, so that Firecrawl stops before connect gives up on the request at 30: a page that takes longer fails with Firecrawl's own answer instead of being charged for and then retried.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Firecrawl account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Firecrawl refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | Firecrawl or connect could not be reached | Try again later |
| `ServiceRefused` | Firecrawl answered with an error, such as `402` for no credits left | Read its `reason` |
| `UnexpectedAnswer` | Firecrawl answered with something this worker cannot read | For a crawl, look with `firecrawl::crawl::items` before starting it again |
| `NeedsPersonApproval` | A crawl without the person's approval of exactly this call, one by hand with `iii call` included (`not_through_harness`); nothing was sent or spent | Ask in a way the person can approve |
| `TooManyPages` | A crawl, a reading search or a map asked for more than its setting (`crawl_pages_most`, `search_read_most`, `map_links_most`); nothing was spent | Ask for fewer, or raise the setting it names |

## Permissions

Search, extract, map, reading a crawl and credits change nothing at Firecrawl, so agents may call them without approval; what they can spend is bounded by `search_read_most` and by one page per extract. Starting a crawl needs approval: it can spend a credit for each of up to `crawl_pages_most` pages, and one more for each page of a PDF. Cancelling one runs without: it spends nothing, and pages already read stay readable.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Firecrawl is reached and where the key goes |
| `src/settings.ts`, `src/limits.ts` | The settings above, and the caps and request options every call shares |
| `src/contracts.ts` | The functions' contracts |
| `src/answers.ts` | What Firecrawl answers, as far as this worker reads it |
| `src/web.ts`, `src/crawls.ts` | The handlers |
| `src/lines.ts` | The line a person approves for a crawl |
| `tests/` | The handlers against a stand-in for connect |
