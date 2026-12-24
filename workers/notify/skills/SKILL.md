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

- Only Inbox, disk-warning, Luma, certificate-renewal, the gateway and Connect may submit device notices. Google Cloud, and Connect without a `deliveryId`, keep personal chat. Other callers cannot send in device mode. Reuse the same `deliveryId` for the same notice. Never resubmit an unknown outcome or turn a refusal into a chat send. Only Inbox may add a decision link. Do not supply actions.

- It reaches only the person. To write to anyone else, use `messages::send`.
- `NowhereToTell` means no chat named as the person's own holds only them when it is sent (or none is named): nothing was sent; say so; do not retry.
- Keep it short: a title of a few words, a body of a sentence or two. Put details behind the `link`.
- Actions are links the person opens; nothing waits for their answer here.

## Functions

- `notify::send` — `title`, `body`, `urgency` (low, normal, urgent), `link`, `actions` (label and link each)
- `notify::status` — only `retrying` of the `pending` notices have an automatic retry. An `expired` notice went unsent for a day and retries stopped. If `storageFailure` is true, counts may be incomplete. Check Inbox before sending anything again.
- `notify::delivery` — look up your own receipt by deliveryId. Only the producer may decide if an open item merits one reminder.
- `notify::withdraw` — Inbox alone can ask the device to dismiss its own settled notice. It cannot decide the request.
- `notify::on-status-change` — private event for changes to delivery counts.

## Observing events

Observe the private `notify::on-status-change` event for aggregate changes. Read status on opening or reconnecting. Capture only `input`. It carries four counts and a storage failure flag.
