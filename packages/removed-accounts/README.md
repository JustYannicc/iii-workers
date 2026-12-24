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
| has the account, renamed or needing its person included | stays |
| said it removed the account, and no longer has it | goes now |
| no longer has it, but this worker did not hear that name was removed (the event was missed, or the account was renamed first) | goes once the account has been missing for a day |
| does not answer, or does not know the service yet | stays, a removal it had said remembered; asked again after a minute, then ever less often, up to an hour |

- **The event alone deletes nothing.** connect says `removed` of a renamed account's old name too.
- **A missing account alone deletes nothing for a day.** connect leaves out of its answers a record it cannot read, as after going back to an older version. Since when an account is missing is kept in iii's `state` (scope `removed-accounts`, key the function's id), only while one is.
- What cannot go yet (a mail being sent, a cursor being read) stays and is tried again, with no second event.

## What a worker hands in

`kept` is a list of `{ owners, forget }` (`Kept`, from `iii-effect-adapters/owner`): whose the records are, and how one account's go.

- `changes(…).kept`: the cursor, the due list and the lock of every key whose poll named an `owner`.
- `ownedIn(scope)`: the records of a `state` scope that hold an `owner` field.
- The worker's own, as `workers/gmail/src/forgetting.ts` does for scheduled sends.

`expire` runs before each look, for what goes with time whatever connect says.

**A record without an owner stays.** One written before its worker named owners gets one at the account's next poll; until then it belongs to nobody.

## Testing

`connectAccounts(service, suite)` from `removed-accounts/testing` stands in for connect's accounts: a test adds, renames and removes them, and takes connect away. `tests/forgets-removed.test.ts` holds every row of the table above.
