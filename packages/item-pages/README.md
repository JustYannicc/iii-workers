# item-pages

What a worker needs to give a page its pull requests and issues (`<worker>::items::*`), beside the questions to its own service. `gitlab` and `jira` use it.

- **The shapes** (`item-pages/format`): an item, its people, state, checks and ties, what can be done with it, a problem and the age of an answer. They name no service, so that one page shows the items of all of them.
- **The event** (`item-pages/change`): what `<worker>::items::on-change` carries, what an observer may ask for (`changeArgs`, with the pattern of the worker's own ids), and `wants`, whether an event is for it. `announce` tells of a change.
- **The clock for what somebody has open** (`openItems`): `showing` goes around the worker's `items::read` and remembers a hash of what it gave out, and `clock` reads each id that observers name again when that answer is due, through the same function. Another answer is told, whoever's read brought it to light. Its times (`read_at`, `refresh_after_ms`, `late`) don't make it another one. After an older answer or none there is one call once the service answers again. An observer may name 50 items; of all observers together 200 are looked at, and with more than 20 each is read less often, so that all of them cost no more than 20 do.
- **The clock for lists** (`roundsOf`, `dueOf`, `lookedAt`): each list that is observed is looked at at its own pace, which the worker says after each look, and one that somebody just began to observe at once. `givenSince` says where that first look has to begin, so that nothing is lost between a page's list and its observer.
- **One reader for everybody:** `keeping()` is a shelf for answers of one shape. The same question asked by five windows is one request. When the service gives no new answer, the last one stands with its age (`late`), but never for an account that may no longer see it.
- **The limit:** a service that says "too many requests" is left alone until then by every question of that account, and `refreshAfter` tells the page when to ask again.
- **Failures:** `readingFrom("GitLab").asPage(who, about)` turns a failed request into the format's words, and gives up on one that takes too long.
- **Several lists as one:** `merged` puts the lists of several accounts in one order, each item once. A page ends at a time and not at a number, so an item that changes meanwhile moves no other out of the way (`cursorOf`, `placeOf`, `nextOf`).

`item-pages/format` and `item-pages/change` need no Node, for a worker's contracts. What is read is kept in memory only, for one connection to the engine, and `keepOnly` forgets what was read as accounts that are gone. While nobody observes the event, neither clock asks the service anything.
