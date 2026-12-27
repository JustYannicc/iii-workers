# item-pages

What a worker needs to give a page its pull requests and issues (`<worker>::items::*`), beside the questions to its own service. `gitlab` and `jira` use it.

- **The shapes** (`item-pages/format`): an item, its people, state, checks and ties, what can be done with it, a problem and the age of an answer. They name no service, so that one page shows the items of all of them.
- **The event** (`item-pages/change`): what `<worker>::items::on-change` carries, what an observer may ask for, and `wants`, whether an event is for it.
- **One reader for everybody:** `keeping()` is a shelf for answers of one shape. The same question asked by five windows is one request. When the service gives no new answer, the last one stands with its age (`late`), but never for an account that may no longer see it.
- **The limit:** a service that says "too many requests" is left alone until then by every question of that account, and `refreshAfter` tells the page when to ask again.
- **Failures:** `readingFrom("GitLab").asPage(who, about)` turns a failed request into the format's words, and gives up on one that takes too long.
- **Several lists as one:** `merged` puts the lists of several accounts in one order, each item once. A page ends at a time and not at a number, so an item that changes meanwhile moves no other out of the way (`cursorOf`, `placeOf`, `nextOf`).

`item-pages/format` and `item-pages/change` need no Node, for a worker's contracts. What is read is kept in memory only, for one connection to the engine, and `keepOnly` forgets what was read as accounts that are gone.
