# nebula

Read a Nebula account’s Watch Later videos and followed creators through [watching](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching). With podcasts enabled, the same account also supplies saved episodes and followed shows.

## Install

After `pnpm install` at the repository root, pack the four local workers. Keep the extracted folders until you stop the scratch engine.

```sh
dir="$(mktemp -d)"
for worker in connect web-sessions watching; do
  bundle="$(pnpm pack-worker "$worker")"
  mkdir "$dir/$worker"
  tar -xzf "$bundle" -C "$dir/$worker"
done
bundle="$(pnpm pack-worker nebula)"
mkdir "$dir/nebula"
tar -xzf "$bundle" -C "$dir/nebula"
pnpm engine --with cron --with database --with browser --with "$dir/connect" --with "$dir/web-sessions" --with "$dir/watching" --with "$dir/nebula"
pnpm call nebula::connections
```

The scratch engine supplies state, secrets and configuration. Watching needs a database connection. Stop the scratch engine with `pnpm engine stop`. Use only synthetic accounts on a scratch engine. For personal accounts, use a trusted installation and run Browser with `III_DISABLE_TRACE_PAYLOADS=1` to keep page data out of its traces. See the [web-sessions trust model](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions#whom-it-trusts).

## Quickstart

Open **Connections** in the iii console. Find **Nebula** and press **Connect Nebula**. Finish signing in by hand in the private tab in **Browser**, and Connections shows the account as connected by itself. If it doesn't, press **I'm signed in**. Web-sessions saves the session in Connect’s secret for that account.

```sh
iii call watching::lists::list services='["nebula"]'
iii call watching::list-items::list service=nebula list=watch-later
iii call watching::list-items::list service=nebula list=followed-channels account=personal
iii call watching::subscriptions::list services='["nebula"]' accounts='{"nebula":["personal"]}'
```

Use your account's own name in place of `personal`: `main` for the first, `main-2` for the next. Renaming an account on Connections doesn't change it. Omit the account to use Connect’s default. Each read opens the selected account’s own tab. If the session expires, open the `sign_in_url` in the `sign_in_required` failure or reconnect in Connections. Calls across services put the failure in `problems`.

## Configuration

Change `include_podcasts` in the console or with `configuration::set` on `default-nebula` in the default Compose namespace (`nebula` when started directly). It defaults to `true`. Turning it off removes Saved Episodes and Followed Podcasts from lists and excludes podcasts from subscriptions.

## Functions

`watching::lists::list` checks the session on Watch Later and returns the supported read-only Library sections. Pass an id to `watching::list-items::list` to read that section in page order.

| List id                  | Nebula section    | Item kind |
| ------------------------ | ----------------- | --------- |
| `watch-later`            | Watch Later       | `video`   |
| `followed-channels`      | Followed Channels | `other`   |
| `saved-podcast-episodes` | Saved Episodes    | `episode` |
| `followed-podcasts`      | Followed Podcasts | `other`   |

Each item carries the account, title and a direct Nebula link. Its id comes from the link’s path. `watching::subscriptions::list` reads the same creators as channels and shows. A changed page gives `unexpected`. Only Nebula’s explicit empty message counts as an empty list.

web-sessions withholds a long slug with a digit in it unless it is made of whole words and short numbers: `the-layover-we-played-tag-across-the-1990s` is withheld, for its `1990s`. The remaining card has no verifiable item link. The worker skips those cards before paging and preserves the order of the others. If every loaded link is withheld, list discovery still works and the item read returns `unavailable`. Subscriptions apply the same rule across channels and enabled podcasts together. An answer of the `watching` layer names them under `problems`, with the number omitted from the whole loaded list on each of its pages. Open the Library in Nebula to see them.

## Known gaps

- The sign-in check looks for a loaded Watch Later card or the empty-state layout. A login form overrides both, even if stale results remain. The check cannot distinguish an error in the same layout from the empty message. Reads verify the message itself. Nebula can draw the Library navigation before it checks the session. The check samples the page once, so a slow load can ask a signed-in person to reconnect. Reads wait for results or a sign-in form and return `sign_in_required` on expiry. A timeout without a recognizable result or login form gives `unexpected`.

- Reads cover the cards the page loads initially. Nebula loads additional cards on scroll. `limit` and `next_cursor` page through loaded cards with direct links only. A null cursor ends that set. A long list may contain more on Nebula. Each call reads the page again, so changes between calls can shift items.
- The form, Library links, card markup and empty messages come from Nebula’s public web app. Tests use synthetic pages. Sign-in, layout, loading times and session renewal with a real account remain unverified.
- The worker only reads these Library sections. Add and remove, progress, watched status, releases, history and the Nebula-specific functions below return `NotOffered`. Make changes in Nebula itself. For example, a releases request reports this problem.

> The nebula backend does not offer reading what is new from the creators the person follows: This operation is not implemented. It needs the person to do this in Nebula.

Nebula's own:

| Function | Does |
| --- | --- |
| `nebula::channels::get` | Refuses with `NotOffered`: a creator's channel, podcast or class |
| `nebula::channel-videos::list` | Refuses with `NotOffered`: its videos or episodes, newest first, or a class's lessons in course order |
| `nebula::following::set` | Refuses with `NotOffered`: follows or unfollows it, which the creator may see. A call the rules hold never runs, and every other call refuses before anything is asked of the person |
| `nebula::videos::list` | Refuses with `NotOffered`: the catalogue, a category, or Originals, Plus, First |
| `nebula::videos::get` | Refuses with `NotOffered`: one video, by slug or id |
| `nebula::videos::search` | Refuses with `NotOffered`: videos, channels, podcasts and classes matching a query |
| `nebula::categories::list` | Refuses with `NotOffered`: Nebula's categories |
| `nebula::membership::get` | Refuses with `NotOffered`: the membership, active, plan, when it renews or ends |
| `nebula::membership::change` | Refuses with `NotOffered`: another plan, cancel or resume, with what it charges among its arguments. It spends money: a call the rules hold never runs, and every other call refuses before anything is asked of the person, spending no approval |

## Permissions

Reading changes nothing, so an agent may call the read functions without approval. `nebula::following::set` acts in the person's name where the creator may see it (`onBehalf: "sends"`), and `nebula::membership::change` spends money (`onBehalf: "spends"`): both are left out, so an agent's call to either needs approval, and the deployment's approval-gate `always_ask` names both, so no mode or grant lifts that; `nebula::following::set::describe` says in one line what, which channel and from which account, and `nebula::membership::change::describe` what, from which account and for how much. Both are served behind the rules' guard, so a held call never runs, and every call that runs refuses with `NotOffered` before it would ask for the person's approval. The `nebula::watching::…` functions are internal: callers reach them through `watching`, whose permissions hold. `nebula::on-config-change` re-reads the settings; agents may not call it.

## Observability

Library reads record the selected account label, podcast setting, loaded count and number of omitted cards on the wide event. Refusals name the unsupported operation. The worker keeps input and output payloads out of traces.
