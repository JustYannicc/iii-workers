---
name: dropout
description: >-
  Dropout for one viewer: its series, their seasons and episodes, search, the viewer profiles on an account, and changing the membership. Every function that reads or changes something in Dropout refuses: with NotOffered, naming the route it needs, or, for marking a video watched behind the layer, with NotPossible. Call it to learn why, then point the person to Dropout's own app. For My List, Continue Watching, the membership, what is new, progress and history use the watching layer, which calls this worker.
---

# dropout

Dropout is a Vimeo OTT storefront, and Vimeo OTT's API serves the store's owner, not its viewers: there is no API for a viewer's account. Every function that reads or changes something in Dropout refuses. Each refuses with `NotOffered`, which names the capability, why, and the signed-in web sessions route it needs, except marking a video watched behind the layer, which refuses with `NotPossible`, as Dropout's own app has no control for it. Tell the person that, and point them to Dropout's own app to do it there.

## When to Use

- Dropout's series, a series' seasons, a season's episodes, or a search of them.
- Which viewer profiles an account has (each has its own My List, Continue Watching and history).
- Changing or cancelling the person's Dropout membership.
- Not for the person's My List, Continue Watching, membership, what is new, progress or history: call `watching::…` (`watching::list-items::list`, `watching::subscriptions::list`), which asks Dropout and every other service at once.

## Boundaries

- Every function that reads or changes something in Dropout refuses, with `NotOffered` or, for marking watched, `NotPossible`; retrying does not help.
- Marking a video watched refuses with `NotPossible`: Dropout's own app has no control for it.
- `dropout::membership::change` spends money: it refuses with `NotOffered` before anything is asked of the person. Pass `charge`, what it costs each period, with change_plan and resume: the contract requires it.
- Series are named by slug, the last part of a series page's address; seasons by number. Item ids are opaque: pass back what a function gave.
- Which profile is the person's, per account, is the `profiles` setting; do not call `dropout::on-config-change`.

## Functions

- `dropout::series::list` — Dropout's series, each as a show with its link.
- `dropout::series::get` — one series and its seasons.
- `dropout::episodes::list` — the episodes of one season of a series, in order.
- `dropout::videos::search` — series and videos matching `query`.
- `dropout::profiles::list` — the viewer profiles on the account.
- `dropout::membership::change` — `action` change_plan (with `plan` and `charge`), cancel, or resume (with `charge`); spends money.
