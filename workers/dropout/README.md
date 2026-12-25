# dropout

Read My List and Continue Watching through [watching](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching). Connect holds each account separately. [web-sessions](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) opens the viewer's own Dropout pages in a private tab and returns the collection cards. The worker needs no Vimeo OTT owner access.

## Install

Dropout is unpublished. Run `pnpm install` at the repository root, then pack the four local workers. The scratch engine supplies state, secrets, HTTP and configuration.

```sh
dir="$(mktemp -d)"
for worker in connect web-sessions watching; do
  bundle="$(pnpm pack-worker "$worker")"
  mkdir "$dir/$worker"
  tar -xzf "$bundle" -C "$dir/$worker"
done
bundle="$(pnpm pack-worker dropout)"
mkdir "$dir/dropout"
tar -xzf "$bundle" -C "$dir/dropout"
pnpm engine --with cron --with database --with '{"worker":"package://browser","environment":{"III_DISABLE_TRACE_PAYLOADS":"1"}}'
```

Give the database worker one SQLite connection for watching's history. Browser needs Chromium. Keep trace payloads disabled for sign-in. Start the local bundles on the same engine.

```sh
pnpm engine --with "$dir/connect" --with "$dir/web-sessions" --with "$dir/watching" --with "$dir/dropout"
pnpm call dropout::connections
```

## Quickstart

In the console, open **Connections → Dropout → Connect**. Sign in on Dropout in iii's Browser. The account connects by itself once you're in, unless you set a viewer profile below; if it doesn't, press **I'm signed in**. The lists have not been read with a real account yet. The sign-in counts when Dropout's Browse page says the viewer is logged in, whatever is on their lists. Connect keeps the saved session for that account. Add another account on the same row for a separate sign-in.

```sh
iii call watching::lists::list services='["dropout"]'
iii call watching::list-items::list service=dropout list=my-list
iii call watching::list-items::list service=dropout list=continue-watching account=home
```

Omit `account` to read Connect's default. To list several accounts' collections together, pass `accounts='{"dropout":["home","second"]}'` to `watching::lists::list`. The layer reports a failed service under `problems` on that call. A single list read fails with `ServiceFailed` and `sign_in_required` when the session expires. Open the returned `sign_in_url` to sign in again.

## Configuration

In `default-dropout` (`dropout` when started directly), `profiles` maps account names to the viewer name chosen in Browser. The default `{}` uses each session's current viewer. With `{"home":"Kids"}`, each page must identify Kids as the current viewer exactly once. The browser must find the current name visible. A missing, hidden, different or duplicate current name stops the read, even if one menu matches. Names offered in the profile picker do not count. Select that profile during sign-in: with any profile set here, the tab stays open until you press **I'm signed in**. The worker never switches profiles or enters a PIN.

## What it reads

Both lists are read-only. Entries follow the page order and carry the account, an opaque item id, a title, the kind when known and a link to Dropout. Use `limit` to cap a response and pass `next_cursor` as `cursor` on the same list and account until it is null. Cards whose links or titles web-sessions withholds are omitted, even when a numeric id is visible. The remaining items keep their order and their own links. The cursor follows source positions, so omitted cards do not count towards `limit`. Changes to the list between calls can shift items.

A read advances past fully withheld pages, up to three pages per call. If every remaining card on those pages was withheld, the read returns `unavailable`. List discovery still names the collections. No item gets a substitute id or a link to its collection.

List discovery can identify a collection without counting its items. The storefront sends the cards with the page, and a list with nothing in it is a bare grid without a message. So the first page of a list is read as empty when its body says the viewer is signed in, its heading and single grid are there, and it holds no card and no link to a further page. Zero cards anywhere else return `unexpected`. Every page must also have the storefront's footer, which comes after the grid: a page that was cut off returns `unexpected`, never a shorter or an empty list. Each page must have a single collection heading and grid, even when another heading uses a different level. Multiple grids, a broken card, duplicate load-more links or a load-more link without the expected next page fail with `unexpected`. A sign-in form or link beside stale results requires sign-in again.

## Known gaps

The public login form, Browse scripts, Continue Watching page and the Series and New Releases grids informed the selectors. The sign-in check reads the `logged-in` and `logged-out` classes the storefront puts on its body: visitors' pages carry the second, and saved signed-in pages of the same platform the first. The address and the empty grid of My List come from the notes of a public browser extension for Dropout. That an empty Continue Watching looks the same to a signed-in viewer is inferred from the page a visitor gets. The same notes say Continue Watching holds progress from Dropout's Roku and Android apps, so it can be empty for someone who watches on the web. Tests use synthetic accounts. The signed-in My List page, a populated Continue Watching page, the account menu and the current profile label have not been verified with a real viewer. Different headings, including translated ones, can prevent a read.

List edits, playback changes, membership changes, membership reads, releases, progress, history, series, episodes, search and profile enumeration return `NotOffered`. For example, adding an item returns the following message.

> The dropout backend does not offer adding a series or video to My List: This operation is not implemented in the Dropout worker. It needs an implementation for the signed-in site.

Marking watched returns `NotPossible`.

## Permissions

Agents read lists through watching. The backend functions are internal. Keep `dropout::membership::change` in the approval gate's `always_ask` rules because it would spend money. It only refuses, and nothing changes: the gate can ask the person about such a call first, and a yes then does nothing. The description function only describes the proposed charge.

## Observability

Read events record the account label, collection and counts. Titles, viewer names and page contents stay out of wide events. The worker disables trace payloads.
