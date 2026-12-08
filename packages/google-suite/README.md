# google-suite

What every Google service worker (`gmail`, `drive`, `sheets`, `calendar` and the rest) shares beyond [connect's kit](../../workers/connect/README.md#adding-a-service).

## `everyAccount(service, account, ask, { concurrency? })`

Runs `ask` for the named account, or, with none named, for every connected Google account that has `service` turned on. It answers `{ results: [{ account, value }], missed: [{ account, reason, sign_in_url? }] }`.

- An account that fails, or waits for a person, is listed in `missed` (with its sign-in link when it has one) and the others still answer.
- When every account asked fails, the first failure is the caller's, so a failure never reads as "nothing found".
- When every account waits for a person, nothing is asked: the result is empty and each account is in `missed` with its link.
- With no account for the service at all, `ask` runs once without a name, so connect's `AccountNotFound` or `SignInRequired`, with its sign-in link, reaches the caller.
- Four accounts are asked at once unless `concurrency` says otherwise; a worker that wants it tunable passes a setting.
- The wide event gets `accounts.{answered, failed, waiting}`: account names (`work`), never who they belong to.

Connect keeps a suite's accounts under the suite's id, so the accounts are listed as `google` and filtered by the service here.

## `reads`, `writes`

Spread into a contract: `defineFunction({ ...writes, id: "gmail::messages::send", … })`.

- `reads` sets `readOnly`: MCP hosts show it, and a view may call the function.
- Both carry the `guard` facts `{ effect, account }` that [the rules](../../workers/connect/README.md#trust) use to hold writes on some accounts. The guard is not in `iii-effect` yet; until it is, `defineFunction` drops `guard` and nothing is asked. When it lands, every contract built with these marks states its facts without being touched.

A call that names no account uses the suite's default account, which the facts cannot name: the rules see `effect: "write"` without `account` for such a call. A rule that holds writes on one account has to resolve the default itself, or hold every write that names none.

## Proving a Google worker without a Google account

`live/stand-in.ts` plays connect and Google on an engine of your own: it serves `connect::request`, `connect::accounts::list` and `connect::services::register`, and answers each request from a fake of the service's API (`live/fake.ts`: the service id, and an answer per request, in the shapes Google documents). Two accounts, `personal` and `work`, have every faked service on; `STAND_IN_ACCOUNTS=a,b` names others.

```sh
# an engine on this machine only: config.yaml
#   workers:
#   - name: iii-worker-manager
#     config: { host: 127.0.0.1, port: 49360 }
iii -c config.yaml
export III_URL=ws://127.0.0.1:49360
node packages/google-suite/live/stand-in.ts workers/gmail/live/fake.ts &
pnpm --filter gmail dev &
pnpm call gmail::messages::search '{"query":"is:unread"}'
```

The stand-in refuses an `III_URL` that is not on this machine: on a shared engine it would take connect's function ids away from the real connect.

When connect's kit grows a fan-out and the marks, this package moves there.
