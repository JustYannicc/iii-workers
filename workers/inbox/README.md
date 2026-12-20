# inbox

Ask a person a question from an automation. The Inbox page in the iii console puts it beside the questions and pending calls in the harness's Needs-you index. The person can answer questions there and open a call in its original conversation.

## Install

```sh
iii call compose::add worker=inbox
```

Run with persistent `state` supporting durable private compare-and-set, `cron`, and [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) configured with the person's own chat. For session items the harness must provide `harness::needs-you::list`. The page reports when that index is unavailable.

## Quickstart

```sh
iii call inbox::raise --json '{"requestId":"draft-7","title":"Which draft should I keep?","choices":["First","Last"]}'
iii call inbox::list
```

The engine must identify the calling worker. An unnamed caller gets `invalid`. Use a stable worker name across retries. Open Inbox in the console, choose a draft and submit the answer. Pass the returned `id` to `inbox::get` to see the result. Omit `choices` to ask for text. A caller can supply a longer `body` and a deadline `expiresAt` in Unix milliseconds.

## Configuration

No settings. Notifications use the destination configured for `notify::send`. Each message asks the person to open Inbox, without copying question text or call arguments to chat. A missing destination leaves delivery pending while the item is open. An uncertain send is never repeated.

## Functions

| Function | Use |
| --- | --- |
| `inbox::raise` | Save a question. The same worker and request id return the same item. A different question under that id fails with `conflict`. |
| `inbox::list` | List what waits. Set `includeClosed` to include saved automation outcomes. `stockAvailable` says whether the harness answered. |
| `inbox::get` | Read one automation question and its outcome by id. |
| `inbox::answer` | Submit the page's replies to an open question. The first valid answer wins. A late or repeated answer fails. |
| `inbox::take` | Claim an outcome once as the worker that asked. Only a successful claim authorizes the next step of that automation. |
| `inbox::refresh` | Internal observer of `harness::on-needs-you`. |

Each minute a cron job records expirations and recovers pending events and notifications. A question stays open until answered or its deadline passes. Reads and answers check the deadline even between ticks. The state worker stores questions and delivery receipts in the private scopes `inbox.questions` and `inbox.delivery`. Both outlive a restart. Outcomes stay available even if the asker is offline. A claim never removes the answer. If a claim's response is lost, check the destination before acting. Use the item id as its idempotency key. Inbox cannot confirm what happened in another system.

### Automation requests

The intended upstream home for `inbox::raise` is a keyed `approval::request` in [approval-gate](https://github.com/iii-hq/workers/tree/main/approval-gate). Stock iii does not offer that function today. The worker name and `requestId` identify a question across attempts. Keep its title, body, choices and deadline stable. A flow can use its question key as `requestId`, keep the returned id and claim the outcome when it can resume. An answer can never release a call or replace an approval receipt.

### Session items

`harness::needs-you::list` supplies session items. Inbox answers ordinary model questions through `harness::ask::answer`. When `acp-client` opens a question or permission card, it appears through the same index. Open the original conversation for the card's controls. A failed relay stays visible there and in Inbox.

For a pending call, use the session and call ID shown in Inbox to match the record in your configured approval client. On engines that restrict decisions to the command line, use the existing approval helper to retrieve the current request and check its namespace and arguments before deciding. The chat link provides context. Inbox shows a redacted excerpt, never releases or edits the call, and cannot supply the rule or reason omitted by the stock gate.

An MCP endpoint that refuses a call without parking a harness turn creates no pending item. A client that needs a decision must hand the action to a supported harness session and follow that session's result. Retrying the refused call or asking an Inbox question cannot create an approval.

## Events

`inbox::on-raised` reports a new automation question and `inbox::on-settled` an answer or expiry. Both carry only `id` and `event_id`. Delivery is at least once while observed. Deduplicate by `event_id` and read current state with `inbox::get`. After downtime check outstanding ids directly. For session changes observe `harness::on-needs-you`.

## Permissions

The default agent guard and the app caller check keep agents out of `inbox::answer`, but a console connection name does not prove a person. No caller supplies an answerer's identity. Treat access to the engine and to the private state accessors as trusted. Grant list and get only to callers allowed to see questions, answers and session summaries.
