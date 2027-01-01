---
name: dropout
description: Find Dropout series, seasons, episodes and videos without an account, and read a connected viewer's My List or Continue Watching through watching.
---

# dropout

The public pages (series, seasons, episodes, search) need no account. For My List and Continue Watching use the watching layer with service `dropout`. The person connects each account separately in Connections and finishes sign-in in iii's Browser.

## When to Use

- Call `dropout::videos::search` to find a series or video by words, and `dropout::series::list` to go through all series.
- Call `dropout::series::get` for a series' seasons, then `dropout::episodes::list` with a `season` number for what it holds. `series` is the last part of the series' link, such as `game-changer`.
- Call `watching::lists::list` for the available lists. Getting their names does not show that the sign-in still works; reading a list does.
- Call `watching::list-items::list` with `list` set to `my-list` or `continue-watching`. Use the requested `account` or omit it for the default. Pass `next_cursor` back as `cursor` for the same account and list.

## Boundaries

- The four public reads take no `account`: they show what anybody sees, never what the person watched or saved.
- Only items of kind `episode` have an episode number. Those of kind `video` in a season are behind-the-scenes and other videos: never number them or count them as episodes.
- `not_found` means Dropout has no such series or season. Search for the right name.
- `left_out` says how many items had a link that could not be read, so do not say that something is missing from Dropout when it is there.
- Search has one page and takes no `cursor`. No items means Dropout said there are no results.
- On `sign_in_required`, give the person the returned `sign_in_url`. They choose the viewer in Browser. The `profiles` setting can require a particular viewer per account.
- Reads omit cards when web-sessions withholds their link or title; `problems` then says how many this read passed over. Describe the returned items as the readable ones. Even after the last page, do not infer a total or claim an absent item is missing from Dropout.
- On `unavailable`, report that the items could not be read. If the reason says every remaining link was withheld, list discovery can still show the collections. Never substitute a collection link for an item.
- On `unexpected`, report that Dropout's page was not recognised. Never report an empty list for a failed read; a list with nothing in it answers with no entries and no `next_cursor`. An empty Continue Watching does not mean nothing is in progress: it may leave out what was watched on the web.
- List edits and the other Dropout reads and writes refuse with `NotOffered`. Marking watched returns `NotPossible`. Retrying those calls will not help.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.

## Functions

- `dropout::series::list` — all series, a page at a time.
- `dropout::series::get` — one series: what it says about itself and its seasons, newest last.
- `dropout::episodes::list` — what a season holds, in order, with a number for each episode.
- `dropout::videos::search` — series and videos by words.
- `dropout::profiles::list` — enumerating viewer profiles is unavailable.
- `dropout::membership::change` — a plan change, cancellation or renewal would spend money and refuses before approval.
- `dropout::membership::change::describe` — describes the proposed membership change and cost.
