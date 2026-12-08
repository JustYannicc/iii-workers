# signalbox-gmail

A person's Gmail as functions on the engine: messages and labels, read only, for any Google account connected through [`signalbox-connect`](../connect).

Gmail is a service of the Google suite. One Google sign-in serves Gmail, [Google Drive](../google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite"). After that, a person opens `<public_url>/connect`, ticks Gmail (and Drive, if they want it) under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"gmail","account":"work"}'   # the link to open
```

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `gmail::messages::list` | Message ids, newest first, by Gmail search or label |
| `gmail::messages::get` | One message's sender, recipients, subject, date, labels and first words |
| `gmail::labels::list` | The account's labels |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter signalbox-gmail dev
pnpm call gmail::messages::list '{"query":"is:unread","limit":5}'
pnpm call gmail::messages::get '{"id":"<id from the list>"}'
```

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Gmail is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Gmail answered with an error, such as 404 for an unknown message | Read its `reason` |
| `UnexpectedAnswer` | Gmail answered with something this worker cannot read | Report it |

## Permissions

Nothing here changes Gmail, but every function reads a person's mail, so none is open to agents without approval until a rule decides what an agent may read unattended.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Gmail in the Google suite: its address, scope and who is signed in |
| `src/contracts.ts` | The functions' contracts and the shape of a message and a label |
| `src/messages.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect |
