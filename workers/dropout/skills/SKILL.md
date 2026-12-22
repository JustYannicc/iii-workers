---
name: dropout
description: Read a connected Dropout viewer's My List or Continue Watching through watching.
---

# dropout

Use the watching layer with service `dropout`. The person connects each account separately in Connections and finishes sign-in in iii's Browser.

## When to Use

- Call `watching::lists::list` for the available lists.
- Call `watching::list-items::list` with `list` set to `my-list` or `continue-watching`. Use the requested `account` or omit it for the default. Pass `next_cursor` back as `cursor` for the same account and list.

## Boundaries

- On `sign_in_required`, give the person the returned `sign_in_url`. They choose the viewer in Browser. The `profiles` setting can require a particular viewer per account.
- Reads omit cards when web-sessions withholds their link or title. Describe the returned items as the readable ones. Even after the last page, do not infer a total or claim an absent item is missing from Dropout.
- On `unavailable`, report that the items could not be read. If the reason says every remaining link was withheld, list discovery can still show the collections. Never substitute a collection link for an item.
- On `unexpected`, report that Dropout's page was not recognised. Never report an empty list for a failed read; a list with nothing in it answers with no entries and no `next_cursor`. An empty Continue Watching does not mean nothing is in progress: it may leave out what was watched on the web.
- List edits and the other Dropout reads and writes refuse with `NotOffered`. Marking watched returns `NotPossible`. Retrying those calls will not help.

## Functions

- `dropout::series::list` — listing series is unavailable.
- `dropout::series::get` — reading a series and its seasons is unavailable.
- `dropout::episodes::list` — listing a season's episodes is unavailable.
- `dropout::videos::search` — searching Dropout is unavailable.
- `dropout::profiles::list` — enumerating viewer profiles is unavailable.
- `dropout::membership::change` — a plan change, cancellation or renewal would spend money and refuses before approval.
- `dropout::membership::change::describe` — describes the proposed membership change and cost.
