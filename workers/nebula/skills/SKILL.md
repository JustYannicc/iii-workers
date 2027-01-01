---
name: nebula
description: >-
  Use watching to read a connected Nebula account’s Watch Later, followed creators and saved podcast episodes.
---

# nebula

The person connects Nebula by hand through Connections and finishes sign-in in iii’s Browser app. Read the Library through watching. Omit the account for Connect’s default.

## When to Use

- Discover supported sections with `watching::lists::list` for Nebula.
- Call `watching::list-items::list` with service `nebula` and list `watch-later`, `followed-channels`, `saved-podcast-episodes` or `followed-podcasts`. Use `account` to select one account.
- Use `watching::subscriptions::list` for channels and shows. The multi-service calls take `services` and an `accounts` map of service names to account names.

## Boundaries

- Report only loaded cards with direct links. Some links may be withheld, and `problems` then says how many of the whole loaded list, on each page again. If all are withheld, the read returns `unavailable`. Direct the person to the Library in Nebula. A null cursor can still leave more items on a long list that requires scrolling. Keep the same account and list when paging.
- Check `problems` on multi-service reads. For `sign_in_required`, give the person the `sign_in_url` from Connect. A changed page is an error. Never report a failed read as an empty Library.
- With `include_podcasts` off, the worker omits podcasts. All changes, releases, history, progress and the direct functions below refuse with `NotOffered`. Point the person to Nebula for those actions.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.

## Functions

- `nebula::channels::get` — a creator's channel, podcast or class: about, category, what is only on Nebula, their links.
- `nebula::channel-videos::list` — a channel's videos or a podcast's episodes, newest first, or a class's lessons in course order; `exclusivity` narrows to Originals, Plus or First.
- `nebula::following::set` — follow (`following: true`) or unfollow a channel as the person.
- `nebula::videos::list` — Nebula's catalogue, newest first, by `category` or `exclusivity`; `unwatched` for what the person has not started.
- `nebula::videos::get` — one video by slug or id.
- `nebula::videos::search` — videos, channels, podcasts and classes matching `query`.
- `nebula::categories::list` — the categories `nebula::videos::list` takes.
- `nebula::membership::get` — the person's membership: active, plan, when it renews or ends.
- `nebula::membership::change` — `action` change_plan (with `plan` and `charge`), cancel, or resume (with `charge`); spends money.
