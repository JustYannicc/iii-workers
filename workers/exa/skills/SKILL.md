---
name: exa
description: >-
  Searches the web with Exa and answers questions from it with citations, for any Exa key a person connected. Use it when an agent needs to find pages it has no address for, or a short sourced answer to a factual question.
---

# exa

This worker turns Exa, a web search engine built for agents, into functions. It finds pages by what they are about rather than by keywords, returns the passages of each page that answer the query, and can write a short answer that names its sources. Every call goes as one Exa key that a person connected through the connect worker by naming where the key is kept in the secret store; the worker itself never holds the key. A person can connect keys of several Exa teams and name each, such as `personal` and `work`, one key per team; every function takes that name as `account` and uses the default one when it is left out.

Reach for it when you need to find something on the web. When you already have a link and want its text, use `web::fetch` with `format: "markdown"` and `offset: 0` (the reader's skill says when `reader::read` reads it instead): they read the site itself and spend no Exa credits, and with the reader they handle posts, PDFs, video and audio. It needs the connect worker (`connect`) running on the same engine and at least one connected Exa key.

## When to Use

- You need pages about a subject and have no address: `exa::web::search`.
- You want news, company or people pages, or papers: `exa::web::search` with `category`. `published_after` narrows to recent pages, except for `company` and `people`, which take no dates.
- You need to stay within some sites, or keep some out: `include_domains`, `exclude_domains`.
- A person asks a factual question and wants a short answer with sources: `exa::web::answer`.
- A research question needs many sources read and summed up: `exa::web::search` with `type` `deep-lite`, which returns a `synthesis` beside the pages.
- You have many result addresses and want their text in one call, or the site will not give the engine its page through `web::fetch` or `reader::read` (a refusal, a sign-in, bot check or consent page, an HTTP 401, 403 or 429): `exa::pages::read`, from Exa's stored copy.
- A function fails with `AccountNotFound` or `SignInRequired`: both carry a `sign_in_url`. Give that link to the person; a new key in the secret store is the only fix.

## Boundaries

- One link to read is `web::fetch`'s, not this worker's. `exa::pages::read` reads only Exa's stored copy of a page, which may be old or missing, and never the site itself. Use it for many pages at once, or for a site that will not give the page to the engine.
- Every call spends the Exa team's credits. `deep` searches and the `exa-pro` model cost more; do not repeat a search to page through it, ask for more `results` instead.
- `deep` searches can take longer than connect waits for an answer (30 seconds) and then fail with `ServiceUnavailable`; `deep-lite` stays well under it.
- It does not run Exa's agent, Websets, monitors or batches.
- A failure with `ServiceRefused` and status 402 means the team is out of credits or over its budget: tell the person; retrying will not help.

## Functions

- `exa::web::search` — find pages by meaning, with their most relevant passages or text, and a synthesis for deep searches.
- `exa::web::answer` — a short answer to a question from a web search, with the pages it drew on.
- `exa::pages::read` — not the way to read one link (that is `web::fetch`), but for many at once or a site that will not give the engine its page: the text of up to 100 pages from Exa's stored copy of the web, without fetching the sites, and which ones Exa has no copy of.
