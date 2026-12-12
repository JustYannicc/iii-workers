---
name: nebula
description: >-
  Nebula for one viewer: creators' channels, following one, Nebula's catalogue with its Originals, Plus and First videos, search, and the person's membership. Every function that reads or changes something in Nebula refuses with NotOffered and names the route it needs, so call it to learn that, then point the person to Nebula's own app. For Watch Later, followed creators, what is new, progress and history use the watching layer, which calls this worker.
---

# nebula

Nebula has no public API for a viewer's account. Every function that reads or changes something in Nebula refuses with `NotOffered`, which names the capability, why, and the signed-in web sessions route it needs. Tell the person that, and point them to Nebula's own app to do it there.

## When to Use

- A creator's channel, podcast or class on Nebula, its videos, or following it.
- Browsing or searching Nebula's catalogue: a category, or only Nebula Originals, Plus or First.
- The person's Nebula membership: what it is, or changing or cancelling it.
- Not for the person's Watch Later, followed creators, what is new, progress or history: call `watching::…` (`watching::list-items::list`, `watching::releases::list`), which asks Nebula and every other service at once.

## Boundaries

- Every function that reads or changes something in Nebula refuses with `NotOffered`; retrying does not help.
- `nebula::following::set` acts as the person where the creator may see it: it refuses with `NotOffered` before anything is asked of the person. `nebula::membership::change` spends money: it refuses with `NotOffered` before anything is asked of the person. Pass `charge`, what it costs each period, with change_plan and resume: the contract requires it.
- Channels are named by slug, the last part of a channel page's address; videos by slug or by the id a function gave. Item ids are opaque: pass back what a function gave.
- The `include_podcasts` setting decides whether the lists, followed creators and what is new reached through `watching` include podcasts; it does not change these functions. Do not call `nebula::on-config-change`.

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
