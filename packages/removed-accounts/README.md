# removed-accounts

What a worker keeps about a connected account goes when the person removes that account on Connections.

A worker that polls an account keeps a cursor of it, and one that acts later keeps what it is to do. Google's terms, among others, do not allow keeping either once the person has disconnected the account.

```ts
// src/contracts.ts
import { accountRemoved } from "removed-accounts/contract";
export const onAccountRemoved = accountRemoved("todoist");

// src/events.ts: the poll says whose its cursor is, and the records are handed on
import { forgetsRemoved, ownerOf } from "removed-accounts";
return {
  changes: found,
  cursor: next,
  owner: ownerOf(yield * service.find(name)),
};

export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [taskEvents.kept],
  service: service.service,
});
```

Merge `forgetting` beside the events' layer in `src/index.ts`, and deny `<worker>::on-account-removed` in `iii-permissions.yaml`. `pnpm check:worker` fails a worker that polls a connected account with `changes()` and hands its records to nobody.

## When something is deleted

`<worker>::on-account-removed` looks when connect says an account was removed (`connect::accounts::on-changed`), a few seconds after the worker starts, about a minute after the engine is back, and every hour. For each account the worker keeps something about, it asks connect whether that account is still there: by its id (`connect::accounts::get-by-id`), then by the time it was connected (`connect::accounts::list`). A rename and a new sign-in keep both.

| connect | What the worker keeps |
| --- | --- |
| has the account, whatever it is called now and whether or not it needs its person | stays |
| said it removed the account, and answers that it has none | goes now |
| answers that it has none, but this worker did not hear that name was removed (the event was missed, or the account was renamed first) | goes once that has been so for a day and 12 answers, each at least half an hour after the one before |
| does not answer, cannot read a record that may be of this suite, or does not know the service yet | stays, a removal it had said remembered; asked again after a minute, then ever less often, up to an hour |

- **The event alone deletes nothing.** connect says `removed` of a renamed account's old name too. An answer that the account is there forgets whatever was said or counted before.
- **A clock that jumps ahead does not make an account removed.** Twelve answers are needed as well as the day, so one that jumps a day right after the first answer shortens the wait to about eleven of the hourly looks, never to one. One set back begins the day again. What goes with age (`expire`) has nothing but the clock: one that is a month ahead makes what is finished a month old.
- That connect says it cannot read a record (`AccountsUnreadable`) needs a connect that has it. An older one answers as if there were no such account, and then only the day of answers stands in between.
- Since when an account is missing is kept in iii's `state` (scope `removed-accounts`, key the function's id), only while one is.
- **Each account and each kind of record goes by itself.** One that cannot (a mail being sent, a cursor being read, a record that does not decode) stays, is named once in the log and tried again, with no second event.

**An account connect had to make anew** keeps its id when the sign-in in the store names it, as every sign-in connect writes does. One stored before connect gave accounts ids comes back, after connect lost its records, as an account with a new id and a new time of connecting. It then looks exactly like one the person removed and connected again, and nothing connect answers tells the two apart: what a worker kept about it goes after the day above. Its name proves nothing, so it is not used.

## What a worker hands in

`kept` is a list of `{ owners, forget }` (`Kept`, from `iii-effect-adapters/owner`): whose the records are, and how one account's go.

- `changes(…).kept`: the cursor, the due list and the lock of every key whose poll named an `owner`.
- `ownedIn(scope)`: the records of a `state` scope that hold an `owner` field.
- The worker's own, as `workers/gmail/src/forgetting.ts` does for scheduled sends.

`expire` runs after each look, for what goes with time whatever connect says. It holds up no removal when it fails.

**A record that names no owner stays,** and so does one that cannot be read. `changes(…).kept` says the latter once in the log; `ownedIn` cannot tell the two apart and says nothing. One written before its worker named owners gets one at the account's next poll; until then it belongs to nobody.

## Testing

`connectAccounts(service, suite)` from `removed-accounts/testing` stands in for connect's accounts: a test adds, renames and removes them, and takes connect away. `tests/forgets-removed.test.ts` holds every row of the table above.
