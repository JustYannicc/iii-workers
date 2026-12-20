# inbox

Ask a person a question from an automation. The Inbox page in the iii console puts it beside the questions and pending calls in the harness's Needs-you index. The person can answer questions there and open a call in its original conversation.

## Install

```sh
iii call compose::add worker=inbox
```

Run with persistent `state` supporting durable private compare-and-set, `cron`, and [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) configured with the person's own chat. For session items the harness must provide `harness::needs-you::list`. The page reports when that index is unavailable.

Install under the name `inbox`. On every start Inbox claims both private scopes from the stock state worker and checks that it returned all three accessors for that name. An alternate `III_WORKER_NAME` prevents startup, even if a previous installation already registered the accessors.

## Quickstart

Configure access first. From an authorized automation worker, use a stable request id and save the returned id.

```ts
const item =
  yield *
  call(ask, {
    requestId: "draft-7",
    title: "Which draft should I keep?",
    choices: ["First", "Last"],
  });
```

Import `call` from `iii-effect` and `ask` from `inbox/contracts`. Omit `choices` for text. A longer `body` and a deadline `expiresAt` in Unix milliseconds are optional. Open Inbox from an authorized console connection and submit an answer. The asking worker can read the result with `inbox::get`.

## Configuration

Access is closed by default. **Only grant access where the engine listener authenticates each caller and binds it to a unique connection name.** A client can choose its own name on an unrestricted engine. Leave the grants empty there. Give only Inbox access to its internal state functions. Restrict direct access to the harness, the gate, observers and traces separately.

Set these environment variables on the worker at startup. Each takes a comma-separated list of exact connection names. Wildcards grant nothing.

| Variable | Access |
| --- | --- |
| `INBOX_OWNERS` | Raise questions and list, read or claim only the questions this worker asked. Keep its name stable across retries. |
| `INBOX_READERS` | List all questions, answers and session items with `scope: "all"`. The console page requests this scope. |
| `INBOX_ANSWERERS` | Answer from an app connection that is also a reader. This grants access to ordinary questions across the whole queue. |

Notifications use the destination configured for `notify::send`. Each message asks the person to open Inbox, without copying question text or call arguments to chat. A missing destination leaves delivery pending while the item is open. An uncertain send is never repeated.

## Functions

| Function | Use |
| --- | --- |
| `inbox::raise` | Save a question. The same worker and request id return the same item. A different question under that id fails with `conflict`. |
| `inbox::list` | List your own questions by default. Set `includeClosed` for outcomes. Only `scope: "all"` reads the harness. There, `stockAvailable: false` means the list may be incomplete. |
| `inbox::get` | Read your own automation question and its outcome by id. Another owner's id returns `missing`. |
| `inbox::answer` | Submit the page's replies to an open question. The first valid answer wins. A late or repeated answer fails. |
| `inbox::take` | Claim an outcome once as the worker that asked. Only a successful claim authorizes the next step of that automation. |
| `inbox::refresh` | Internal observer of `harness::on-needs-you`. |

Each minute a cron job records expirations and recovers pending events and notifications. A question stays open until answered or its deadline passes. Inbox checks the deadline after reading the question, at answer acceptance. An answer checked at or after the deadline fails. An earlier valid answer can finish writing after the deadline if its compare-and-set wins against expiry. The state worker stores questions and delivery receipts in the private scopes `inbox.questions` and `inbox.delivery`. Both outlive a restart. Outcomes stay available even if the asker is offline. A claim never removes the answer. If a claim's response is lost, check the destination before acting. Use the item id as its idempotency key. Inbox cannot confirm what happened in another system.

### Automation requests

The intended upstream home for `inbox::raise` is a keyed `approval::request` in [approval-gate](https://github.com/iii-hq/workers/tree/main/approval-gate). Stock iii does not offer that function today. The worker name and `requestId` identify a question across attempts. Keep its title, body, choices and deadline stable. A flow can use its question key as `requestId`, keep the returned id and claim the outcome when it can resume. An answer can never release a call or replace an approval receipt.

### Session items

`harness::needs-you::list` supplies session items. Inbox answers ordinary model questions through `harness::ask::answer`. When `acp-client` opens a question or permission card, it appears through the same index. Open the original conversation for the card's controls. An expired question that still blocks the session stays in the waiting list with a chat link. If a detail lookup fails, other items remain available and the page warns that the list is incomplete. A failed relay stays visible there and in Inbox.

For a pending call, use the session and call ID shown in Inbox to match the record in your configured approval client. On engines that restrict decisions to the command line, use the existing approval helper to retrieve the current request and check its namespace and arguments before deciding. The chat link provides context. Inbox shows a redacted excerpt, never releases or edits the call, and cannot supply the rule or reason omitted by the stock gate.

An MCP endpoint that refuses a call without parking a harness turn creates no pending item. A client that needs a decision must hand the action to a supported harness session and follow that session's result. Retrying the refused call or asking an Inbox question cannot create an approval.

## Events

`inbox::on-raised` reports a new automation question and `inbox::on-settled` an answer or expiry. Both carry only `id` and `event_id`. Delivery is at least once while observed. Publishers share a lease and recheck the receipt before raising an event. A crash before the receipt is saved or a lease expiring during publication can repeat the same event id. Deduplicate by `event_id` and read current state with `inbox::get`. After downtime check outstanding ids directly. For session changes observe `harness::on-needs-you`.

## Permissions

The default agent guard denies the entire Inbox namespace. The app caller check on `inbox::answer` keeps harness agents out, but proves neither which page made the call nor who is using it. Every page sharing an authorized connection has the same access. Missing or ungranted caller names are refused with `forbidden`. Never grant shared agent gateways a worker's identity. A name in a request or its metadata grants nothing.
