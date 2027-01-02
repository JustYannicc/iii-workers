# google-suite

What every Google service worker (`gmail`, `google-drive`, `google-sheets`, `google-calendar` and the rest) shares beyond [connect's kit](../../workers/connect/README.md#adding-a-service).

To connect real Google accounts (the OAuth client, scopes per service, the opt-in services, what only the account's owner can do), read [Connecting the Google suite](https://github.com/JustYannicc/iii-workers/blob/main/docs/connecting-google.md).

## `everyAccount(service, account, ask, { concurrency? })`

Runs `ask` for the named account, or, with none named, for every connected Google account that has `service` turned on. It answers `{ results: [{ account, value }], missed: [{ account, reason, sign_in_url? }] }`.

- An account that fails, or waits for a person, is listed in `missed` (with its sign-in link when it has one) and the others still answer.
- A question a service asks the person first (`QuestionOpen`) is the caller's failure, once every account has answered: noted among the missed, nobody would be asked.
- When every account asked fails, the first failure is the caller's, so a failure never reads as "nothing found".
- When every account waits for a person, nothing is asked: the result is empty and each account is in `missed` with its link.
- With no account for the service at all, `ask` runs once for the account connect lists as default (without a name when none is), so connect's `SignInRequired` or `AccountNotFound`, with its sign-in link, reaches the caller. Should it answer, because the service was turned on since the listing, the result names that account, so a caller can pass it back as `account`; `(default)` appears only when no account is listed as default.
- Four accounts are asked at once unless `concurrency` says otherwise; a worker that wants it tunable passes a setting.
- The wide event gets `accounts.{answered, failed, waiting}`: account names (`work`), never who they belong to.

Connect keeps a suite's accounts under the suite's id, so the accounts are listed as `google` and filtered by the service here.

## `accountOn(service, account, read)`

The name of the account given, or of the service's default, once `service` (what `defineService` answers) is on for it. When it is not, `read` (the path of any read of that service) is asked, so that connect refuses it before it reaches Google, with the link that turns the service on. For a function that goes to two Google services one after the other, such as making a file through `google-drive` and then writing into it: each service has a default account of its own, so the second is always told the name, and nothing is made that the first cannot open.

For changes that need Drive, `driveChangeAccount(service, account)` resolves the account and checks its route in one lookup. It and `accountOn` refuse accounts whose agents use Google's tools before making a request.

## `callDrive(contract, input)`

Calls a function of the `google-drive` worker, which makes, copies and moves the files the other workers write into. Google's refusals come through as they are. A call the engine ends says whether something may have been done: google-drive not running is `ServiceUnavailable` and an input it does not take, or a call the engine does not let through, `ServiceRefused`, and nothing was done; anything else, such as no answer in time or the worker stopping in the middle, is `UnexpectedAnswer` for a change, since the file may exist.

## `google-suite/asking`: `change`, `asking`, `askingWithTotals`, `refused`

A worker's writes are made with these instead of `defineFunction`, so that each says whom it acts for and refuses a field it does not take, inside its lists and objects too. The line is written with, and held by, [`person-approval/line`](../person-approval/README.md#saying-what-the-call-would-do): a call whose line cannot show the person all of it is refused, and nothing changes; a card for it says that it will be.

- `change({ id, description, error, input, output })` is `"nobody_else"`: the person's own, or what can be taken back. With `refuses`, one that would be once its route is built. One that sounds like a deletion says in `keeps` why nothing is lost for good: `IN_HISTORY` for an edit the file's version history has, `IN_TRASH` for a file in Drive's trash.
- `asking({ …, line })` is `"sends"` and answers `{ contract, describe }`. Its handler starts with `requirePersonApproval(contract)`; serve `describe` with `implementDescription(describe, describe.line)`. `wrong` says of a call, in the worker's own words, why no approval would help. `tooMuch` says, in such words too, what to do about a call whose line has no room.
- `askingWithTotals({ …, line })` is the same for a function whose calls can name more than the line has room for: its line answers with [`elseTotals`](../person-approval/README.md#saying-what-the-call-would-do), and every call of it runs only once the person was shown the whole call.
- `refused({ …, line, onBehalf, refuses })` cannot act yet, and would be `"sends"` or `"administers"`.
- `heldTo(what, holds)` fails with `NotWhatWasApproved` when something reads otherwise than the call the person approved says.

- `lined({ id, input, line, wrong?, tooMuch? })` is what `asking` is made of, for a contract with failures of its own: its `parts` go into `defineFunction`, and `describing(contract)` is the contract of its line.

`google-suite/words` has what the lines share: `between` puts pieces together with something else than a comma, `clearest` takes the first of several wordings that fits, and `inWords` the long one of two unless it has no room or would cut a text so short that it says too little. Both try every wording with all that is [said of its addresses](../person-approval/README.md#addresses) before any with less. `knownBy` cuts a text the person has to recognise, and names the address one starts with where cutting would leave nothing of it.

`google-suite/mentions` has what a comment needs beside them: `naming(text)` names every address in it, with what is odd about it, and the filter `allNamed` refuses a text in which one could be missed or shown as another: a domain in other than plain letters, or a character nobody sees beside an `@`.

`google-suite/links` has `linkSaid(link)`, a link whole with what is odd about its address: a mail link is judged without its subject, and a telephone number or a place in the file is none.

`google-suite/formulas` says of what is typed into a cell whether it stays inside the spreadsheet (`staysInside`). `google-suite/formula-addresses` reads one that may not: `addressesOf(typed)` says whether each address in `IMAGE`, the `IMPORT` functions and `HYPERLINK` is all written in it (`written`), has something from the sheet behind its host (`cells_along`) or leads where the formula does not say (`unknown`), and which addresses to say beside it (`toSay`).

`google-suite/led-to` reads where the links lead in what other people get. `ledToByHtml(html)`, `ledToByText(text)` and `ledToByWords(href, words)`, for one link such as a file with a title, answer every link by its place, as `placesOf` of `google-suite/link-places` names it (the host a browser goes to, whom a mail link writes to, a phone number, a link that opens an app). `shownAs` is another host or mail address that the words of the link name, and `isUnseen` says that nobody could tell this place from the link for another reason: a mail link that also writes to somebody its words do not say, a name before the host, a `<base>`. The HTML is read by `google-suite/html-text`, which follows the HTML standard and gives its text. `google-suite/led-said` puts them in the order of a line: `apart(links)` gives the places the person has to read by name (`named`: those, then the odd ones) and the `others`, hosts before phone numbers; `linksPiece` and `linksInWords` say where they lead, as a piece of a line and as words, with what is shown instead: each name, or how many, or that once for all where there is no room. `workers/google-calendar/src/event-links.ts` shows a line made of them.

`google-suite/fields` is for a function that takes Google's own request objects. `fieldTable(text)` reads the fields of each type from Google's discovery document, and `whyNotTaken(table, type, value)` says which field is not among them, at any depth. A field that a mask (`fields`) names and that has no value goes back to Google's default: with the input `resets` and the check `resetsSaid(table)`, a call has to say each of them; `*` names every field.

`google-suite/testing` holds all of a worker's functions that ask to one table, one row each: `casesOf(askingOf(gate, worker), unshownFields)(contract, describe, { input, line, body, elsewhere, samples, held, crowd })`. For each row it checks that nothing is sent without the person's approval, that an approved call sends exactly one change, that nothing changes when Google has something else than the call says (`elsewhere`), and, with `person-approval/testing`'s `unshownFields`, that every field of the input changes the line (`samples`; `held` says what holds a field it leaves out), beside long texts too (`crowd`), which refuse none of these calls (`refusedWhenLong`, for a table of a worker's own). `asked` allows a call as shown whole unless told `allowed: "by its line"`, and the stand-in gate signs its answers with a key of the test's own. `thatAsk(handlers)` names the functions the table has to have. `workers/google-drive/tests/asks.test.ts` shows it.

## `getMany(service, { account, path, name, values, query })`

One GET that names many things, as Google's `batchGet` methods take them: the parameter `name` repeated for each of `values`. A request's `query` holds one value for each name, so they go into the path's own query, as placeholders that connect fills from `params`, and what connect records of the request holds none of them. `path` is the worker's own words. How many values a method takes at once is on its page: ask for more in several calls. Which answer belongs to which value is for the answer to say, not its place in the list.

## `reads`, `writes`

Spread into a contract: `defineFunction({ ...writes, id: "gmail::messages::send", … })`.

- `reads` sets `readOnly`: MCP hosts show it, and a view may call the function.
- Both carry the `guard` facts `{ effect, account }` that [the rules](../../workers/connect/README.md#trust) use to hold writes on some accounts. The guard is not in `iii-effect` yet; until it is, `defineFunction` drops `guard` and nothing is asked. When it lands, every contract built with these marks states its facts without being touched.

A call that names no account uses the suite's default account, which the facts cannot name: the rules see `effect: "write"` without `account` for such a call. A rule that holds writes on one account has to resolve the default itself, or hold every write that names none.

## `googleTools({ url, names, counts })`

The `api.tools` of a Google service whose worker calls Google's own tools ([connect's README](../../workers/connect/README.md#tools-of-the-services-own)): how a person's no, an administrator's block and a spent quota read, and the day Google counts in (midnight Pacific, 5,000 calls for each product). `counts` names the tools Google counts as several, from the product's quota page.

`google-suite/testing/tools` has the schemas Google publishes (`gmailTools`, written by `pnpm tool-schemas` from the list Google's servers answer without a sign-in) and Google's refusals as it documents them (`googleDeclined`, `googleBlocked`, `googleRefusal`).

## Proving a Google worker without a Google account

`live/stand-in.ts` plays connect and Google on this worktree's scratch engine (`pnpm engine`): it serves `connect::request`, `connect::accounts::get`, `connect::accounts::list` and `connect::services::register`, and answers each request from a fake of the service's API (`live/fake.ts`: the service id, and an answer per request, in the shapes Google documents). Two accounts, `personal` and `work`, have every faked service on; `STAND_IN_ACCOUNTS=a,b` names others.

```sh
pnpm engine     # this worktree's scratch engine; writes its III_URL into .env
node --env-file=.env --import ./scripts/engine-check.ts packages/google-suite/live/stand-in.ts workers/<service>/live/fake.ts &
pnpm --filter <service> dev &
pnpm call <service>::<things>::<verb> '{}'
pnpm engine stop
```

It answers as connect does where a worker could tell: a service that did not register, or whose description is in none of Google's suites, is `UnknownService` or `ServiceRejected`; an unknown account is `AccountNotFound` for the suite. A fake's 401 is passed on as an answer: connect's renew-and-retry is not played.

It refuses an `III_URL` that is not on this machine or is on the default port 49134, and stops before registering anything when the engine already serves `connect::request`: on a shared engine it would take connect's function ids away from the real connect, and a tunnel to one looks local.

## Trying a Google sign-in without a Google account

`live/sign-in.ts` plays Google's side of a sign-in for the real connect: a consent page with a box per permission, so part of a request can be granted, a button for Google's own error page, which sends nobody back, and the token and who-am-I endpoints. It registers the services of the workers' own descriptions with every address moved to this machine.

```sh
pnpm engine --with secrets --with cron --with ade
pnpm --filter connect dev &
node --env-file=.env --import ./scripts/engine-check.ts packages/google-suite/live/sign-in.ts workers/{gmail,google-drive,google-admin}/src/service.ts &
```

Set connect's `public_url` to the scratch engine's http address, open **Connections** in the console, give the Google app any client ID and press **Connect Google**. It listens on `127.0.0.1:4390`; `STAND_IN_PORT` names another port.

When connect's kit grows a fan-out and the marks, this package moves there.
