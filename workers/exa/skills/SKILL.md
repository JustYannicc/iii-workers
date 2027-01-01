---
name: exa
description: >-
  Searches the web with Exa and answers questions from it with citations, for any Exa key a person connected. Use it when an agent needs to find pages it has no address for, or a short sourced answer to a factual question.
---

# exa

Exa finds pages by meaning, returns relevant passages and can write a short answer that names its sources. A person can add several Exa keys in Connections. Pass the requested account name as `account` or omit it to use the default. Connect adds the key to the request. Never ask for a key in chat.

Reach for it when you need to find something on the web. When you already have a link and want its text, use `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead): they read the site itself and spend no Exa credits, and with the reader they handle posts, PDFs, video and audio. It needs the connect worker (`connect`) running on the same engine and at least one connected Exa key.

## When to Use

- You need pages about a subject and have no address: `exa::web::search`.
- You want news, company or people pages, or papers: `exa::web::search` with `category`. `published_after` narrows to recent pages, except for `company` and `people`, which take no dates.
- You need to stay within some sites, or keep some out: `include_domains`, `exclude_domains`.
- A person asks a factual question and wants a short answer with sources: `exa::web::answer`.
- A research question needs many sources read and summed up: `exa::web::search` with `type` `deep-lite`, which returns a `synthesis` beside the pages.
- You have many result addresses and want their text in one call, or the site will not give the engine its page through `web::fetch` or `reader::read` (a refusal, a sign-in, bot check or consent page, an HTTP 401, 403 or 429): `exa::pages::read`, from Exa's stored copy.

## Boundaries

A search sets `more` when more matches may exist. In searches and stored pages, `text_possibly_cut_off` marks text that reached the character limit.

- An account shows as connected once Exa took its key. There is no need to call `connect::accounts::check` for a key you are about to use: a successful search, answer or page read shows the same.
- On `AccountNotFound`, check the requested name or direct the person to Connections to add the account. On `SignInRequired`, direct them to that account in Connections. After a 401 on a search, answer or page read, the person can use **Reconnect** on that row to replace the key. Keep the requested account instead of retrying with another.
- One link to read is `web::fetch`'s, not this worker's. `exa::pages::read` reads only Exa's stored copy of a page, which may be old or missing, and never the site itself. Use it for many pages at once, or for a site that will not give the page to the engine.
- Every call spends the Exa team's credits. `deep` searches and the `exa-pro` model cost more; do not repeat a search to page through it: narrow the query, or ask for more `results` up to the limit. One call takes at most 10 pages unless the person set another limit; more fails with `TooManyPages`, which names the limit, and nothing is spent.
- `deep` searches can take longer than connect waits for an answer (30 seconds) and then fail with `ServiceUnavailable`; `deep-lite` stays well under it.
- It does not run Exa's agent, Websets, monitors or batches.
- A failure with `ServiceRefused` and status 402 means the team is out of credits or over its budget: tell the person; retrying will not help.

## Functions

- `exa::web::search` — find pages by meaning, with their most relevant passages or text, and a synthesis for deep searches.
- `exa::web::answer` — a short answer to a question from a web search, with the pages it drew on.
- `exa::pages::read` — deprecated, a second way to read a link; the text of several pages from Exa's stored copy of the web, without fetching the sites, and which ones Exa has no copy of.
