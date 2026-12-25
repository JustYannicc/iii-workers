# linked-items

What a worker needs to answer iii's harness about the pull requests, issues and tickets linked to a chat (`<worker>::linked-items::read` and `::find`) when a person has several accounts on several hosts. `gitlab` and `jira` use it.

- `readInTurn({ accounts, groups, ask, late })`: every group of items (one project, one site) is asked of the accounts on its host in turn, for what is still missing. `ask` tells what it finds as soon as it knows and fails when it could not learn of the rest, so what was told stays. The answer is `{ found, unread, unreached }`, and `inOrder(items, read, refused)` puts it in the order of the call. Hosts don't wait for each other, and each host gets four requests at once.
- `firstAnswer({ accounts, ask, late })`: the answer of the first account that has one.
- `titleLine(title)`: a title as one line of at most 300 characters.

The harness waits 25 seconds for a call, so both end after 20 with what they have by then. Listing the accounts counts too, and gets half of it. An account that hangs only uses its share of the time that is left, so the next one still gets its turn. A request under way at the end is no longer waited for, but the service still gets it.

The chat keeps what it knew of an item that is left out. `unread` tells the ones that may well be there: nobody knew them, and somebody could not be asked. Both fail only when no account answered at all, with what the first one was refused for. An `ask` of `readInTurn` that answers `false` says that the account doesn't reach the place: that is neither an answer nor a refusal, and when none of them does, its items are `unreached`.

`refused` tells the items nobody was asked about, each with a `reason` (`invalid_kind`, `invalid_scope`, `invalid_key`, `other_host`) and a `message` that says what to change. `Refusal` is its schema; the names are those of iii's `github` worker.
