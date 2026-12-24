# exa

[Exa](https://exa.ai)'s web search as functions on the engine: find pages by meaning, answer a question with citations, and read pages from Exa's copy of the web. It works for any Exa key connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

iii has no search layer to sit behind: its `web` worker only fetches, and no stock or registry worker searches the web with a choice of engines. So this is a service worker of its own; if iii adds a stock `search` contract, Exa becomes one provider of it ([docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md)).

The worker holds no key. It tells connect how Exa is reached, and sends every request through `connect::request`, which adds the account's key in Exa's `x-api-key` header and sends it only to `https://api.exa.ai`.

## Install

```sh
iii call compose::add worker=exa worker=connect
```

## Quickstart

These examples spend Exa credits. [Connect a key](#connect-a-key) first and run only the call you need.

```sh
iii call exa::web::search query="essays on deep modules in software design" results=3
# { "results": [{ "url": "…", "title": "…", "highlights": ["…"] }, …], "cost_dollars": … }

iii call exa::web::answer query="When was the Rust 1.0 release?"
# { "answer": "…", "citations": [{ "url": "…", "title": "…" }, …], "cost_dollars": … }

iii call exa::pages::read urls='["https://exa.ai"]'
# { "pages": [{ "url": "https://exa.ai", "title": "…", "text": "…" }], "missed": [], "cost_dollars": … }
```

## Configuration

What a call gets when it does not say, and the most pages one call may ask for. Changed in iii while the worker runs, under the entry `default-exa` in the default Compose namespace (`exa` when started directly):

| Setting | Default | What it changes |
| --- | --- | --- |
| `searchType` | `auto` | `auto`, `lite` (cheapest, fastest), `deep-lite` or `deep` (several steps and a synthesis, at a higher price; `deep` can take longer than connect waits, 30 seconds) |
| `results` | `10` | How many pages a search returns when the call does not say, never more than `pagesMost` |
| `pagesMost` | `10` | Most pages one call may ask for, as results or as pages to read, 1 to 100. Exa charges for each page read, and for each search result past 10 |
| `searchContents` | `highlights` | What each result carries: `none`, `highlights` or `text` |
| `searchTextCharacters` | `4000` | Most characters of text per result when a search asks for text |
| `pageCharacters` | `20000` | Most characters of text per page from `exa::pages::read` |
| `answerModel` | `exa` | `exa`, or `exa-pro`, which searches more widely and costs more |

```sh
iii call configuration::set id=default-exa value='{"searchType":"lite"}'
```

### Connect a key

Create a key under [API Keys](https://dashboard.exa.ai/api-keys) in Exa's dashboard. In the iii console, open **Connections**, find **Exa** and enter the key there. Connect stores it and adds an account. Repeat for another key. Connect gives each account a distinct name. You can rename it afterwards. Pass its name as `account` to select it. Keep keys out of chat and commands.

Connect tries the key as you paste it and keeps only one Exa accepts. The check asks for a page read without naming a page, which Exa refuses for what is missing only once it has accepted the key. Exa prices page reads by the page, so there is nothing in it to charge for. It runs when the key is given and with Connect's other checks. **Check now** on the account's row makes one at once.

HTTP 401 on a call raises `SignInRequired` and marks that account `needs_sign_in`. Choose **Reconnect** on that row to enter a new key for the same account. A 402 on the check, or a second 403 minutes after the first, keeps the key and says what Exa answered, until a call works again.

## Functions

Every function takes `account`, the name of a connected Exa key, and uses the default one without it. None changes anything at Exa, but each spends the team's credits; each answer carries `cost_dollars`, Exa's own estimate.

| Function | Does |
| --- | --- |
| `exa::web::search` | Finds pages by meaning (`POST /search`), with filters for sites, dates, category and country. Each result carries its most relevant passages, its text, or neither. A `deep-lite` or `deep` search also returns a `synthesis`. The `company` and `people` categories take no dates, and `people` no `exclude_domains`: Exa refuses them, so the worker refuses them first, before any credits are spent. A day alone (`2026-01-31`) is sent as its first moment in UTC |
| `exa::web::answer` | Answers a question from a web search (`POST /answer`), with the pages it drew on |
| `exa::pages::read` | Deprecated: a second way to read a link. The text of up to `pagesMost` pages by address from Exa's stored copy of the web (`POST /contents` with `maxAgeHours: -1`), without fetching the sites, and which pages Exa has no copy of, with its reason |

```sh
pnpm --filter connect dev
pnpm --filter exa dev
pnpm call exa::web::search '{"query":"essays on deep modules in software design","results":3}'
pnpm call exa::web::answer '{"query":"When was the Rust 1.0 release?"}'
pnpm call exa::pages::read '{"urls":["https://exa.ai"]}'
```

### Search and the reader

`exa::pages::read` is deprecated: it is a second way to read a link, and reading belongs to `web::fetch`, which reads every kind of link where `web`'s `page_reader` names the [reader](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader); for the text of what a search found, ask the search for it (`contents: "text"`).

Turning one link into text is `web::fetch`'s job, with the [reader](https://github.com/JustYannicc/iii-workers/tree/main/workers/reader) behind it where `web` has a page reader and `reader::read` beside it where it has not (the reader's skill says when): they read any page themselves, with no credits spent, and handle posts, PDFs, and video and audio where the media worker can read them, fetching the page from its site as it is now. `exa::pages::read` does what they cannot: it reads several pages in one call from Exa's stored copy of the web, and never contacts the sites. A site that blocks automated visitors or the engine's address can still be read, at the age Exa last saw it. It never fetches pages fresh.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `TooManyPages` | The call asks for more pages than `pagesMost` allows. Nothing was sent or spent | For a search, ask for fewer results, and change the query if they are not the right ones. For pages to read, split `urls` into several calls. Or raise the setting |
| `AccountNotFound` | No Exa account exists under that name, or there is no default | Check the account name or add the account in Connections |
| `SignInRequired` | Exa refused the key, or the key is unavailable | Check the reason on that account in Connections and replace the key there if needed |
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
| `src/service.ts`   | Where Connect sends the key and checks its use |
| `src/settings.ts`  | The defaults a person can change               |
| `src/contracts.ts` | The functions' contracts                       |
| `src/functions.ts` | The handlers, and Exa's answers as they arrive |
| `tests/`           | The handlers against a stand-in for connect    |
