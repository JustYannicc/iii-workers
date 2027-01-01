---
name: notify
description: >-
  Tells the person something that needs them, wherever they read messages: an approval waiting, an alert, something that opened. One call with a title, a body, how urgent it is, a link and choices. Use it whenever an automation or agent must reach the person, instead of messaging them yourself.
---

# notify

One function to tell the person something. It arrives as a message in a chat named as the person's own that they already read, such as Message yourself on WhatsApp, through `messages::notes::send`. It reaches nobody but the person, so it needs no approval.

## When to Use

- Something needs the person: an approval waiting, a failure they must fix, an enrolment that opened.
- An automation finished something the person asked to hear about.

## Boundaries

- In device mode only the workers its README names may send. An agent cannot. Reuse the same `deliveryId` for the same notice. Never resubmit an unknown outcome or turn a refusal into a chat send. Only Inbox may add a decision link.

- It reaches only the person. To write to anyone else, use `messages::send`.
- `NowhereToTell` means nothing was sent. Usually no chat named as the person's own holds only them (or none is named): say so; do not retry. Only when it says `passing: true` send the same notice once more.
- `OutcomeUnknown` (the chat) means it may have arrived: say so, and send it again only when missing it would be worse than reading it twice. `DeliveryUnknown` (the device) means the same, but never send it again: iii shows the notice.
- A call that failed with the code `caller_unanswered` sent nothing either: the engine did not say who called. Send the same notice once more.
- Keep it short: a title of a few words, a body of a sentence or two. Put whose account it is, and why, into `details`: in device mode they stay in iii. A personal chat gets them too, so its preview may show them.
- Actions are links the person opens; nothing waits for their answer here.

## Functions

- `notify::send` — `title`, `body`, `details`, `urgency` (low, normal, urgent), `link`, `actions` (label and link each)
- `notify::status` — only `retrying` of the `pending` notices have an automatic retry. An `expired` notice went unsent for a day and retries stopped. If `storageFailure` is true, counts may be incomplete. Check Inbox before sending anything again.
- `notify::delivery` — look up your own receipt by deliveryId. Only the producer may decide if an open item merits one reminder.
- `notify::withdraw` — a worker takes back its own notice once it is over. It decides nothing.
- `notify::notices` — the notices that still stand, for the inbox worker alone.
- `notify::chat-notice` — for iii's harness alone: tells on the device that a chat needs the person, is done, failed or reached its limit.
- `notify::tell-way` — only the `notifications` worker can send or take back a phone notice this way.
- `notify::on-status-change` — private event for changes to delivery counts.

## Observing events

Observe the private `notify::on-status-change` event for aggregate changes. Read status on opening or reconnecting. Capture only `input`. It carries four counts and a storage failure flag.
