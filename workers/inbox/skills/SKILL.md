---
name: inbox
description: >-
  Help an authorized automation ask a person a question and retrieve its outcome. Direct the person to the console for session items.
---

# inbox

Inbox saves automation questions and shows them beside the harness's questions and pending calls. A person answers in the console. Where Inbox's decision page is turned on, they can decide a held call there.

## When to Use

- For a decision an automation can wait for, save a stable request id and the returned item id.
- To catch up after downtime, read outstanding items by id. In an agent turn, use the harness's own question card to pause the turn.

## Boundaries

- The default agent guard denies Inbox calls. Use the harness to ask from an agent turn. A worker needs a granted identity. Stop on forbidden.
- Never answer for the person. Direct the person to their configured approval client with the session and call ID. Chat provides context. A refused MCP call with no pending item has no decision to collect.
- Only a successful claim lets the asking worker act. After an uncertain claim, check the destination before doing anything. Reuse the item id as its idempotency key.
- Inbox checks the deadline at acceptance. A winning answer can finish saving later. An answer is never approval to send or spend. No Inbox function decides a held call: the person decides in their approval client, or on Inbox's decision page where it is turned on.
- `inbox::raise`, `inbox::answer` and `inbox::take` refuse a call with a field they do not take ("it takes no field …") and change nothing: correct the name and call again.

## Functions

- `inbox::raise` — ask with a title and stable requestId. Omit choices for text. Optional expiresAt is Unix milliseconds. A changed request with the same id fails.
- `inbox::list` — list your own questions, with includeClosed for outcomes. Only queue readers and the console page can request scope "all", and the page without a grant gets session items alone (onlyChats). In that scope stockAvailable false means the list may be incomplete.
- `inbox::get` — read your own item by id, even after it closes. Other workers’ ids return missing.
- `inbox::take` — claim one outcome as the asking worker. A repeated claim fails.
- `inbox::notices` — the console page only: what iii's workers told the person and that is not over.
- `inbox::answer` — the console page only. A question from an automation needs both reader and answer grants. A second or late answer fails.
- `inbox::decide-link` — for the worker `page-calls` only: where the person decides a call their own click waits on.
- `inbox::refresh` — internal observer of the harness index.
- `inbox::on-raised` — observe new automation questions.
- `inbox::on-settled` — observe answered or expired automation questions.

## Observing events

Observe settlement to wake a waiting automation. Deduplicate by event_id, then read the item. Recheck saved ids on restart because observers can miss events while offline.

```ts
worker.registerFunction("drafts::on-answer", async ({ input }) => {
  await resumeDraft(input.id, input.event_id);
  return null;
});
worker.observe(
  { function_id: "inbox::on-settled", capture: ["input"] },
  "drafts::on-answer"
);
```
