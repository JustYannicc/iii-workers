# exa

[Exa](https://exa.ai)'s web search as functions on the engine: find pages by meaning, answer a question with citations, and read pages from Exa's copy of the web. It works for any Exa key connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

iii has no search layer to sit behind: its `web` worker only fetches, and no stock or registry worker searches the web with a choice of engines. So this is a service worker of its own; if iii adds a stock `search` contract, Exa becomes one provider of it ([docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md)).

The worker holds no key. It tells connect how Exa is reached, and sends every request through `connect::request`, which adds the account's key in Exa's `x-api-key` header and sends it only to `https://api.exa.ai`.

## Install

```sh
iii call compose::add worker=exa worker=connect
```

## Quickstart

With an Exa key connected ([below](#connect-a-key)):

```sh
iii call exa::web::search query="essays on deep modules in software design" results=3
# { "results": [{ "url": "…", "title": "…", "highlights": ["…"] }, …], "cost_dollars": … }

iii call exa::web::answer query="When was the Rust 1.0 release?"
# { "answer": "…", "citations": [{ "url": "…", "title": "…" }, …], "cost_dollars": … }

iii call exa::pages::read urls='["https://exa.ai"]'
# { "pages": [{ "url": "https://exa.ai", "title": "…", "text": "…" }], "missed": [], "cost_dollars": … }
```

## Configuration

What a call gets when it does not say. Changed in iii while the worker runs, under the entry `default-exa` in the default Compose namespace (`exa` when started directly):

| Setting | Default | What it changes |
| --- | --- | --- |
| `searchType` | `auto` | `auto`, `lite` (cheapest, fastest), `deep-lite` or `deep` |
| `results` | `10` | How many pages a search returns, 1 to 100 |
| `searchContents` | `highlights` | What each result carries: `none`, `highlights` or `text` |
| `searchTextCharacters` | `4000` | Most characters of text per result when a search asks for text |
| `pageCharacters` | `20000` | Most characters of text per page from `exa::pages::read` |
| `answerModel` | `exa` | `exa`, or `exa-pro`, which searches more widely and costs more |

```sh
iii call configuration::set id=default-exa value='{"searchType":"lite"}'
```

### Connect a key

Create a key in Exa's dashboard (API keys). Put it in the engine's secret store under a name of your own and allow `connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://EXA_KEY`, and press **Link Exa key**. The key itself is never typed on the page or into a chat.

An agent can link one the same way:

On the Accounts page in iii's console, under the service, give the key: the console keeps it in the secret store with connect as its only reader, the one kind of key connect links (`connect::accounts::link` is the page's alone).

Connect links the key without checking it. Exa has no request that says whose a key is and spends nothing: its team request, under the Websets API, refuses an ordinary key with the same 401 as a made-up one. So each key is an account under the name the person gives it, such as `personal` or `work`, and a key Exa refuses shows on its first call as `SignInRequired`: the account then needs a person, and putting a working key in the store under the same name connects it again by itself.

## Functions

Every function takes `account`, the name of a connected Exa key, and uses the default one without it. None changes anything at Exa, but each spends the team's credits; each answer carries `cost_dollars`, Exa's own estimate.

| Function | Does |
| --- | --- |
| `exa::web::search` | Finds pages by meaning (`POST /search`), with filters for sites, dates, category and country. Each result carries its most relevant passages, its text, or neither. A `deep-lite` or `deep` search also returns a `synthesis`. The `company` and `people` categories take no dates, and `people` no `exclude_domains`: Exa refuses them, so the worker refuses them first, before any credits are spent. A day alone (`2026-01-31`) is sent as its first moment in UTC |
| `exa::web::answer` | Answers a question from a web search (`POST /answer`), with the pages it drew on |
| `exa::pages::read` | Deprecated: a second way to read a link. The text of up to 100 pages by address from Exa's stored copy of the web (`POST /contents` with `maxAgeHours: -1`), without fetching the sites, and which pages Exa has no copy of, with its reason |

```sh
pnpm --filter connect dev
pnpm --filter exa dev
pnpm call exa::web::search '{"query":"essays on deep modules in software design","results":3}'
pnpm call exa::web::answer '{"query":"When was the Rust 1.0 release?"}'
pnpm call exa::pages::read '{"urls":["https://exa.ai"]}'
```

### Search and the reader

`exa::pages::read` is deprecated: it is a second way to read a link, and reading belongs to `web::fetch`, which reads every kind of link where `web`'s `page_reader` names the [reader](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader); for the text of what a search found, ask the search for it (`contents: "text"`).

Turning one link into text is `web::fetch`'s job, with the [reader](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader) behind it where `web` has a page reader and `reader::read` beside it where it has not (the reader's skill says when): they read any page themselves, with no credits spent, and handle posts, PDFs, and video and audio where the media worker can read them, fetching the page from its site as it is now. `exa::pages::read` does what they cannot: it reads up to 100 pages in one call from Exa's stored copy of the web, and never contacts the sites. A site that blocks automated visitors or the engine's address can still be read, at the age Exa last saw it. It never fetches pages fresh.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Exa key is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Exa refused the key, or the key is gone from the secret store | A person puts a working key in the store |
| `ServiceUnavailable` | Exa or connect could not be reached, or Exa took longer than connect waits (30 seconds), as a `deep` search can | Try again later, or a lighter search type |
| `ServiceRefused` | Exa answered with an error: 402 when the team is out of credits or over its budget, 400 for a request it does not accept, 429 when too many run at once | Read its `reason` |
| `UnexpectedAnswer` | Exa answered with something this worker cannot read | Nothing was changed; try again, or report it |

## Permissions

All three functions only read, so agents may call them without approval. They spend credits: a deployment that wants a person to approve that takes them off the list in `iii-permissions.yaml`, or sets a budget in Exa's dashboard.

## What it leaves out

Exa's API has more than this: its research agent, Websets (lists of companies or people built and enriched over time), monitors, batches, find-similar, and the team's webhooks and imports. None was in use; they come back with the importer for generated tools, or are added here by hand when wanted.

## Files

| File               | For                                            |
| ------------------ | ---------------------------------------------- |
| `src/service.ts`   | How Exa is reached and whose a key is          |
| `src/settings.ts`  | The defaults a person can change               |
| `src/contracts.ts` | The functions' contracts                       |
| `src/functions.ts` | The handlers, and Exa's answers as they arrive |
| `tests/`           | The handlers against a stand-in for connect    |
