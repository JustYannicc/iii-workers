---
name: notify
description: >-
  Tells the person something that needs them, wherever they read messages: an approval waiting, an alert, something that opened. One call with a title, a body, how urgent it is, a link and choices. Use it whenever an automation or agent must reach the person, instead of messaging them yourself.
---

# notify

One function to tell the person something. It arrives as a message in a chat named as the person's own that they already read, such as Message yourself on WhatsApp, through `messages`. A device that can show it more directly can take its place later; callers do not change.

## When to Use

- Something needs the person: an approval waiting, a failure they must fix, an enrolment that opened.
- An automation finished something the person asked to hear about.

## Boundaries

- It reaches only the person. To write to anyone else, use `messages::send`.
- `NowhereToTell` means no chat named as the person's own holds only them now (or none is named): say so; do not retry.
- `NeedsPersonApproval` means the person's chat gained someone as it was sent: nothing was sent; say so; do not retry.
- Keep it short: a title of a few words, a body of a sentence or two. Put details behind the `link`.
- Actions are links the person opens; nothing waits for their answer here.

## Functions

- `notify::send` — `title`, `body`, `urgency` (low, normal, urgent), `link`, `actions` (label and link each)
