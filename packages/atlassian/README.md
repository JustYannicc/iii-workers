# atlassian

What the Atlassian suite's service workers share: [`jira`](../../workers/jira), and Confluence and Jira Service Management beside it. One Atlassian sign-in serves them all, each asking for its own scopes; every product's API lives under `https://api.atlassian.com/ex/<product>/<cloud id>/…`, so one account reaches every site its person can and the site is chosen per call.

- `atlassian({ id, name, about, scopes })`: a product's description for connect (`defineService`): Atlassian's OAuth 2.0 (3LO) endpoints, `audience=api.atlassian.com` and `prompt=consent`, rotating refresh tokens, the operator's OAuth app, the suite `atlassian`, and who signed in from `https://api.atlassian.com/me`. It adds `read:me` and `offline_access` to the product's scopes, and names `atlassian-token` in `accounts_in`, so connect lists the tokens among the product's accounts.
- `tokenAccounts`: the service `atlassian-token`, an API token instead of a sign-in, for every product at once ([what a person does and what differs](../../workers/jira/README.md#an-api-token-instead-of-a-sign-in)). The Jira worker registers it. `sendingAs(service, isToken)` is what an account's requests go through: the product's kit, or the token's, which turns a path for a sign-in into the site's own and refuses one a site does not have.
- `findAccount(service)`, `accountsOn(service)`, `connectedNames(service)`: the kit's `find`, a listing and its `connected`, over the signed-in accounts and the tokens together.
- `sitesLayer(service, product, identifying?)`, giving `SiteLookup`: `list(account)` and `resolve(account, site, preferred)`, which answers the account, its site and whether it is a token. Which account a call means comes from `connect::accounts::list` for both suites, so the default account is known by its own name and the call is sent as it. A signed-in account's sites come from `GET /oauth/token/accessible-resources`, filtered to the ones the product's scopes were granted on: `identifying` when given (Service Management, which also asks for Jira's scopes, names its own), else the service's own. A token is for the one site its person gave with it, its cloud id read from the site's public `/_edge/tenant_info` (`TenantLookup`; Atlassian not answering there is `ServiceUnavailable`, a 404 "no site there"), and only valid `*.atlassian.net` hosts are looked up. Answers are kept a minute in Effect `Cache`s of at most 256 entries; failures are never kept. `SiteNotFound` names the sites to choose from.
- `siteField`, `Site`, `SiteNotFound`: the `site` input every product function takes, and its failure.
- Tests build the lookup once with `makeSiteLookup(service, product)` and provide `TenantLookup` themselves.
- `toAdf(text)`, `fromAdf(document)`: plain text to and from Atlassian Document Format, the JSON Jira keeps descriptions and comments in. Blank lines part paragraphs; reading keeps lists, headings, mentions, cards and status by what they show, and drops formatting. What has no words, such as a picture or an app's block, leaves `[…]` where it stands, and struck-out words read `~~so~~`.

## Atlassian's REST APIs as functions

Every operation Atlassian publishes for a product is a typed function, generated from Atlassian's own OpenAPI documents rather than written by hand:

- `openapi/sources.json` pins each document (Jira platform, Jira Software, Confluence v2 and v1, Jira Service Management, its Assets and its Operations API for on-call and alerts) by address and sha256, names the POST operations that only read (a JQL search), and lists the operations left out with the reason: those only a Connect or Forge app's own credential may call, those Atlassian offers to basic authentication only, and those it keeps for a service of its own. They are left out by method and path, since an internal address can share its operation id with a public one. `nullable` lists fields that may be null by Atlassian's own words though their type does not say so. `numbers` lists fields of answers that Atlassian's own examples give as numbers though their type says text; both are read.
- `pnpm --filter atlassian openapi` fetches each document, refuses one whose hash changed (a person reads the change and pins the new hash), and writes `openapi/<document>.json`: per operation its name, method, path, read or write, the OAuth scopes it names, and its input as JSON Schema (path and query parameters, and `body` for JSON or `files` for an upload).
- The same run writes `openapi/deprecated.json`: which operations Atlassian's documents say go away, until when, and what to use instead. It is read from the document as Atlassian has it now, also when the tables stay with the pinned one, since an end that comes nearer is news a caller needs at once. A function's description says it first: `Deprecated: by Atlassian's document it stops working on 30 January 2027. Use jira::agile::get-issues-for-board-jsis instead.` Where a document names nothing to use, the description says that. What only a notice of Atlassian's says, its changelog or an announcement, stands by hand under `notices` in `openapi/sources.json`, with its address: what to use instead, or an end the document lacks or has wrong. The description then says where the end is from. The run stops once the document names what a notice has, or another end than the one the notice corrects. A date the script cannot read stops it, and a test fails for an operation a table flags and `deprecated.json` lacks.
- And it writes `openapi/replaces.json`: what a write does to what is there and not in the call, in the sentences of Atlassian's document that say so ("Any fields not present in the request JSON will be set to null."). A summary alone ("Update sprint") does not tell, so the description of the function carries them. It reads descriptions, not fields. Where Atlassian says it only of a field, or not at all, a sentence of ours stands by hand under `ours` in `openapi/sources.json`; the description has it behind "In our words:". `insteadOf` names a sentence of Atlassian's it stands for, one that misleads by itself. A description stops the run when its only words of replacing are in sentences the script leaves out, until a person carries one, says it under `ours`, or names each such sentence under `aside`, with what it is about. So does one that sends to another operation ("See `DELETE …`"), and an entry of `aside` or `insteadOf` whose sentence is gone. A word the script does not know passes unseen.
- And it writes `openapi/tasks.json`: which writes only begin what they do. Atlassian answers those with 303 and works on in a task. Such a function answers `{ started, finished, task_id, task, look }` and never that it is done: `finished` is true only when the task says `COMPLETE`, which it can be with errors, and then `look` says so; `task` is as Atlassian has it, whatever its form, and null when it could not be read, and `look` says where to look and not to send it again meanwhile. The task is read once, right after. One that is `FAILED`, `CANCELLED` or `DEAD` by then fails as `TaskFailed`: part of it may be done. It needs `begin` on `at`, which `begins({ root, site }, sendHeld)` makes of the kit's `sendHeld`, with nothing followed (`src/tasks.ts`); without it such a function is refused unsent. The redirect names the task, and only one under this call's own site is taken for it. Where it leads to the site's own address connect tells only the host, so `started` is `"likely"` and `task_id` null: Atlassian documents the 303 as its success, and a page there would look the same. A redirect to anywhere else, or one Atlassian documents no task for, fails with 303, since nobody can tell what became of it. A bulk edit (`submit-bulk-edit`) answers 201 with a task of another sort, which has a read of its own and says of each issue what became of it: `src/tasks.ts` names it, and it answers in the same way, with how many of how many in `look` when the task doesn't account for every issue.
- `apiFunctions({ table, failure, at })` (`src/api.ts`, with the tables in `atlassian/tables`) turns a table into functions `<worker>::<segment>::<operation>`, such as `jira::api::get-issue`. The input is imported from the JSON Schema; reads are `readOnly`, the rest writes. `at` is the product's site lookup: it gives the path prefix (`/ex/jira/<cloud id>`) and sends as the account the site was chosen for. An upload is sent as `multipart/form-data` bytes, a part per file. The output is the operation's documented answer, read leniently: nothing in it is required, any value may be null, numbers need not be whole, and enumerations, formats and limits are not enforced, so the registry and agents see the shape while a real answer, which drifts from Atlassian's documents, is passed on whole. An operation that documents no answer (204) answers null; one documenting nothing usable answers any JSON, and the table lists it under `loosened`.
- Bodies: JSON under `body`; a multipart upload's files under `files`; and for an operation that takes the bytes themselves (an avatar's image) one `file: { base64, content_type }`. A query parameter Atlassian documents as an object takes text, several values separated by commas.
- An answer in another form than documented (a number for a text, a list for an object) is passed on as it came, never a failure: a change has gone out by the time its answer is read, and whoever reads a failure sends it again. The contract takes any JSON beside the documented answer; the wide event has the operation's name in `undocumented_answer`, and nothing of the answer.
- `catalogBlock(tables, lines)` and `node scripts/catalog.ts <skill> <lines> <table>...`: every generated function named in a worker's skill under `## Functions`, grouped by the area Atlassian files it under, in a fixed number of lines between `<!-- generated: … -->` markers. One that Atlassian takes away has `(deprecated)` behind it.
- Scopes: each operation records the scope sets any one of which lets an OAuth token call it (Atlassian's classic and granular alternatives). Given the service's `scopes` and a `refuse`, `apiFunctions` fails an operation none of whose sets is within them before sending it (`scopeRefusal` says which scope it needs): Atlassian would answer 401, and two of those make connect mark the sign-in broken. An operation answering a file's bytes goes through the `at`'s `download` (connect's `service.download`), or is refused without one. `refused`, keyed `<segment>::<operation>`, refuses an operation unsent whatever the scopes, with its own reason and route: one whose answer is a credential, say. Given the service's `withhold`, a field it names takes any JSON in the answers, since connect answers `[withheld]` in its place where Atlassian documents an object. A request whose body carries such a field (on the endpoints the service names it for) is refused unsent: a credential is not taken in clear. What the service withholds is read in `src/withheld.ts`, and `src/request.ts` builds the request an operation's call becomes.
- Where a call goes: a document's `root` is `site` (paths under the site's `/ex/<product>/<cloud id>`) or `api` (from api.atlassian.com, as the Operations API's `/jsm/ops/api/{cloudId}/…`). A `cloudId` in a path is filled from the site the call chose, never asked for; another variable of a document's base path (Assets' `workspaceId`) is asked for. An operation Atlassian offers only to an app's own credential or to basic authentication (`oauth: false`) is refused unsent. Operations whose answer is a file though documented as JSON are listed under `files` and go through the download.

## What each write does in a person's name

`apiFunctions` leaves writes unmarked. A worker that has sorted its writes uses `markedFunctions` instead. It brings one table, `src/marks.ts`, and the look-ups its names need; the rest is here. What the marks mean is in [`person-approval`](../person-approval) and [docs/acting-for-a-person.md](../../docs/acting-for-a-person.md#which-mark).

### The table

`marks` has one entry per write, by `<segment>::<operation>` (`api::add-comment`), each with `why`. Write it from Atlassian's documentation of the operation: nothing is derived from a name or an HTTP method.

```ts
const asks = asking<Site, typeof Failure.Type, SiteServices>({ people });

export const marks: Marks<Site, typeof Failure.Type, SiteServices> = {
  "api::add-comment": {
    asks: asks({
      also: { "body.body": richText("saying") },
      names: { issue: issueTitle(["issueIdOrKey"]) },
      said: ["issueIdOrKey"],
      says: ({ most, name, text }) =>
        `Comment on ${text("issueIdOrKey")} ${quoted(name("issue"), most)}`,
    }),
    mark: "sends",
    why: "Its watchers are mailed.",
  },
  "api::set-favourite-for-filter": {
    mark: "nobody_else",
    takes: ["id"],
    why: "Only the person's own list of stars.",
  },
  "api::create-screen": {
    mark: "administers",
    refuses: "a screen is shared by every project that uses it",
    route: "A Jira admin, in Jira's settings.",
    why: "Shared by many projects.",
  },
};
```

| Entry | What the function does |
| --- | --- |
| `mark: "nobody_else"` with `takes` | Runs |
| `mark: "sends"` with `asks` | Asks the person, by its line |
| `mark: "deletes_for_good"` with `asks` | Asks the same way. It reaches nobody else, but takes from the person what no bin, archive or `before` gives back. What takes from others stays `sends` |
| Any mark with `refuses` and `route` | Always refuses. `administers` needs them |

Beside the first two:

- **`before`** reads what the call replaces, just before it is sent. The names are held to what the person approved after that, so what goes back is no newer than what they read. Where `filled` sends it back, it is read once more after the names, and the change is refused when something else would go back. The function then answers `{ answer, before }`. An old value goes nowhere else: failures end up in traces.
- **`filled`** puts back what Atlassian would empty, for an operation that takes everything there is: the call to send, `given` laid over what `before` read. When that cannot be told, nothing is changed. The line says that the rest stays.
- **`note`** is one sentence for the contract's description: what a caller has to know beyond Atlassian's summary, such as what a failed call may have done.
- **`without`** names fields left out on purpose, each with why. The contract's description says it, and so does the refusal.
- **`keeps`** says in one sentence why nothing is lost for good, for a `nobody_else` write whose name sounds like a deletion (`remove-preference`). It goes into the contract, and `pnpm check:worker` asks for it.
- **`refusedFor`** refuses a call for what it says, and nothing changes. The gate may ask about it first: the line then says that it will be refused, and why.

### Fields

A function takes only the fields its entry lists, at any depth (`body.visibility.type`): those in `takes`, or in `said` and `also`. They alone are in its contract. Atlassian documents one body for reading and writing, so most of a body does nothing: assigning an issue takes a whole user, of which the account id counts. A call with any other field is refused by the field's name, never run without it. `account`, `site` and `names` are always taken.

### The line

The person reads `says`, then every field of `also` the call has, then whose account it is. The line has at most 256 characters.

- `said` lists the fields `says` shows itself.
- `also` maps each other field to how it shows: `words` (a long text, cut visibly, with its length), `richText` (Atlassian's formatted text), `exact` and `exactList` (names, addresses, dates: whole), `either` (a yes or no, in words), `someone` (a person who is given something: by name, with the end of their account id), `calledAs` (an id, by a name the call carries). A `Show` of your own returns the words, or undefined when it cannot say all of the value; the call is then refused.
- In `says`, shorten a title or a free text with `quoted(text, most)`. People, projects, files, addresses and accounts go in whole, with `whole` or `wholeList`. A line that does not fit even so refuses the call, and says that it will be refused.
- A line of your own names whoever is given something with `holder(id)`: the name and the end of the account id (`"Ada Lovelace" (id …7d4ef5)`), quotes and all, since two people can share a name. It names anybody else with `person(id)` where the name stands whole, and with `called(id)` inside a text. Whoever only stands in a text is named at the line's end (`It names "Ada Lovelace"`), told by account id, so two people of one name both show.
- Say what is lost as well as what is sent.
- A formatted text that takes the place of another can hold what no line can show, such as a picture. List its field in `stays`: `names.kept` then says what stays (`2 pictures or files`), the line has that whole (`keeping 2 pictures or files`), and nobody inside it is looked up. In the text the line quotes, `[…]` stands where each of them does, so the words before and after are never read as one sentence. The handler reads the text there is and compares the `kept` of `partedIn` of both: the same parts, in the same order. Without `stays` such a text is refused.
- **A call that cannot be made smaller** (a list replaced as a whole, a page that mentions eight people) can name more than fits. Give its entry `counts: true`: where the names have no room, the line is made once more with `counted` true, says how many there are, and ends with `More: open the whole call`. Whoever only stands in a text is counted by itself. Since such a line can leave names out, every call of the function runs only on an allow by someone who was shown the whole call, one that fits too, as [person-approval](../person-approval/README.md#a-call-that-names-more-than-fits) does with `askedWithTotals`. Count only what the call itself holds.
- **What no line can show is the first reason,** before a name the call lacks: giving the name would not help. A name comes first where it may be what is wrong: a mention shows once its person is named, and so does a field whose `also` looks at another name of the call. With `counts`, a field that only the line with numbers shows is shown by that one, and is no such reason.
- `tooMuch` says what to do about a call that no line can show, where "do less at once" would not help; a function of the call where that depends on it.
- An account that stands for many, such as everyone who is not signed in, is told by `asking({ standsForMany })`, a function of its id that answers the words for it. Nobody looks it up, whatever Atlassian would answer, and a line that counts still says it in these words.

### Names

An id says nothing to a person. A call carries what the things it names are called now, under `names`; the person reads that, and after the approval each is read from Atlassian once more. One that is called otherwise, or that cannot be read, fails with `NotWhatWasApproved`, and nothing is sent.

- `one({ description, of, read, when })` is one name, `several({ description, of, read, count })` a list in the order of the call. Without `count` only Atlassian knows how many there are (everyone in a role now), and the order does not matter. `of` lists the fields that hold the ids. `places` says what each of several is for, such as an issue's key: `NotWhatWasApproved` then has it in `which`, and nothing of what stands there. A list can have `undefined` for one that cannot be read.
- `read` answers undefined when it cannot tell: a field that is missing, a refusal, a page that says more follow. An empty list means that there is nobody.
- People need no entry. Everyone named by account id is found by itself, in fields called `accountId` and in mentions, and has to stand in `names.people`; `asking({ people })` reads them. List a field that holds an account id under another name (`body.leadAccountId`) in `people`.
- A text in a format of its own (Confluence's storage format, a document as a JSON string) is a plain string here, and whoever it mentions is not found. Give `asking({ mentions, people })` a `mentions(call)` that answers their account ids: they are then counted, held to their names after the approval and named in the line like everyone else. Where it cannot read a text it answers `undefined`, never an empty list, and the call is refused. Show such a field with a `Show` of your own, which writes a mention with `called(id)` and refuses what it cannot read; `called` with an id nobody counted refuses the call too, wherever in the text it stands. For a document as a JSON string, parse it and hand it to `peopleWithin(document)` and `shownText(document, called)`.

### Wiring a worker

1. `src/api.ts`: `const functions = markedFunctions({ at, failure, marks, refuse, scopes, tables, withhold })`, and `export const { act, refusalOf } = functions`. `refuse` answers the worker's `NotOffered`.
2. `src/contracts/generated.ts` exports every contract of `functions.contracts` under `exportName(key)`, and every one of `functions.lines`.
3. `src/generated-handlers.ts` is what `await handlersFile(tables, marks)` from `atlassian/handlers` returns: one handler per function that asks or refuses, written out, since `pnpm check:worker` reads handlers as text and could not see an approval made in a loop. A script writes the file, and a test compares it with what the script would write now.
4. Serve `functions.served` (the reads, what runs, the describe functions) and `generatedHandlers`.
5. `administers` ids go into agent-guard's `default-deny.json` and, denied, into the worker's `iii-permissions.yaml`.

### Functions written by hand

One that asks keeps to the same rules with `askedByHand(spec, mark)`: `mark` is an entry as in the table, and the input is made with `openInput({ …, names: namesField(mark) })`, so that a field nobody takes is refused by name, at any depth. It gives the `contract`, the describe function (`line`, its contract; `describe`, served) and `heldTo`. The worker writes the handler, in this order:

```ts
implement(createComment, (input) =>
  Effect.gen(function* () {
    yield* requirePersonApproval(createComment);
    const at = yield* siteOf(input);
    yield* createCommentAsked.heldTo(input, at);
    // …then the change
  })
);
```

One that always refuses says `refuses` in its contract and is served by person-approval's `refusing`; its `approvalDescribe` can be `<worker>::refused::describe`, which `markedFunctions` serves.

### What holds it

- `markedFunctions` throws, naming each, for a write without an entry, an entry for no write, one that acts though the service's scopes never let it, a field the operation does not have, and a required one the entry does not take. The contracts are built of it, so the worker's tests and `pnpm check:worker` fail there, not only its start.
- `unshownFields(functions, examples)` from `atlassian/testing` belongs in every worker's tests. It takes one full call per function that asks, changes it field by field and reports each field that does not change the line, each that has no example, and each place where an unknown field would pass unseen. `others` gives a second value for a field that takes only some, `instead` a whole other call where a field cannot change alone. Give several examples where one call with every field does not fit a line. For functions written by hand, hand it their contracts, marks and `shown`.
- `act` takes only person-approval's proof, and sends the arguments that were approved.

What it does not hold: between reading a name and sending the change somebody can still rename the thing, since Atlassian has no way to make one depend on the other. Whether a line says the right thing about an operation is for a reader, with Atlassian's page beside it.
