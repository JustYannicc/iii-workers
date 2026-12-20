---
name: inbox
description: >-
  Ask a person a question from an automation or find what is waiting across sessions in the iii console.
---

# inbox

Inbox saves automation questions and shows them beside the harness's questions and pending calls. A person answers in the console.

## When to Use

- For a decision an automation can wait for, save a stable request id and the returned item id.
- To catch up after downtime, read outstanding items by id. In an agent turn, use the harness's own question card to pause the turn.

## Boundaries

- Never answer for the person. Direct the person to their configured approval client with the session and call ID. Chat provides context. A refused MCP call with no pending item has no decision to collect.
- Only a successful claim lets the asking worker act. After an uncertain claim, check the destination before doing anything. Reuse the item id as its idempotency key.
- No answer by the deadline means expired. An answer is never approval to send or spend.

## Functions

- `inbox::raise` — ask with a title and stable requestId. Omit choices for text. Optional expiresAt is Unix milliseconds. A changed request with the same id fails.
- `inbox::list` — see open items or includeClosed for saved outcomes. If stockAvailable is false, session items are unavailable.
- `inbox::get` — read an automation item by id, even after it closes.
- `inbox::take` — claim one outcome as the asking worker. A repeated claim fails.
- `inbox::answer` — console only. A second or late answer fails.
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
