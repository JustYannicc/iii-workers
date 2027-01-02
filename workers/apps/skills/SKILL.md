---
name: apps
description: >-
  Makes things happen by themselves: "every morning at 8, tell me x", "every weekday", "whenever a mail arrives, do y". Use its apps::automations::save for a wish like that when its steps can be written down beforehand, instead of harness::observe or a cron schedule, which are for waking you in your own chat, or for a schedule a worker sets or a person saves in cron. Also shows every app on the engine with what it can do and what starts it: reach for it when the person asks what they have installed or running.
---

# apps

An app is a worker on the engine; an automation is an app described as data: what starts it, and the steps it takes. `apps::automations::save` stores one and it works at once, with no code, no deployment and no restart. Each run makes its calls under the engine's rules for any agent, which may allow more than your own chat does: a step that sends, spends, deletes for good or changes something at home waits for the person's yes, every time, and a run can wait for days. Steps cost no tokens, except `think` and `chat` steps.

To build one: find the event and the functions (`directory::search_functions`, or `engine::functions::list`; events are the functions marked private), read their fields with `engine::functions::info`, save, then tell the person in a sentence what it will do, which steps will ask them (`asksFirst` in the answer), that it may first run for older changes when `mayStartForOlder` is true, and, when `watching` is false, which app has to come back first. An event says that something changed, not what is in it: the first step is usually the function its description names for reading the item. Never guess an id or a field; `NotSaved` lists every problem at once, so correct them all and save again. To change one, read it with `apps::automations::get`, and save all of it with your change, its `id` and its `revision`: what you leave out is gone, and the person is told what is different when they are asked; leave `on` out unless the person asked for it. The person may have to confirm the save: say what it will do before you call it. The input's schema carries a whole example.

`{{mail.subject}}` is a field of what the step `mail` answered, `{{event.…}}` a field of what started the run. A text that is only `{{path}}` keeps the value's type; `{{path?}}` may be missing; `{{path|time}}` and `{{path|date}}` take 09:30 or 2026-01-31 out of a timestamp. A scheduled run's event is `{ date, clock, time, dayStarts, dayEnds }`, that day in its time zone, so a calendar can be asked from `{{event.dayStarts}}` to `{{event.dayEnds}}`. Titles are what the person reads in the diagram: plain words.

## When to Use

- The person wants something done each time something happens, or at set times.
- The person wants to change, pause, start or understand an automation they have.
- A chain of calls you just made by hand should be repeatable: save it with the trigger `byHand` and start it with `apps::automations::run`.
- The person asks what apps they have, what one can do, or what reacts to what.

## Boundaries

`runsLeft` counts older saved runs beyond the latest 20. When `leftOutUnavailable` is true, the number of items without a chat or runs that ended early could not be read.

- Do not add an `ask` step before a call that already asks: the person would be asked twice. Use `ask` for a choice only they can make, or to show a text where `notify::send` cannot deliver.
- Prefer `if`, `collect` and plain calls over `think`: a `think` step costs tokens on every run.
- "Each mail in its own chat" is a `chat` step inside `each` (every day at 9: a `schedule`, a call that lists, `each`, an `if` or a `think` that decides, `chat`), or after an event. Write its `task` out, with no `{{path}}`; what it is about goes whole into `about`. The agent in it calls nothing, so it knows only what `about` holds and what the person writes. One run starts at most five, one automation twenty within a day and all together fifty (settings of Apps); the person is told how many items were left out.
- For one message about a list, use `collect` and send its `text`; `each` would send one per item.
- A run sees an answer whole or not at all: ask functions for few items and few fields, since more than about 250 KB fails the step.
- Work that needs an agent to decide what to do next is not an automation: use a scheduled chat or iii's `workflow`.
- One that starts too often within an hour (20 times, unless you set `mostRunsPerHour`) is paused and the person told. Ask how often to expect it when it may be more, and never let one start from what it does itself, such as every mail in a folder it sends to.
- Where something goes (a recipient, an address) cannot come from a `think` step; take it from the event, from what a function answered, or write it in.
- Switching off or removing also stops its runs under way.
- A run keeps the steps it started with; a change reaches the next run.
- Events of iii itself (`session`, `state`, `approval`, `harness`, `cron` and the like) cannot start one; for set times use the `schedule` trigger. No step may call those workers either, nor `slack`, `kanban`, `home` or `github::exec`, whatever the settings say, unless the function's `metadata` has `read_only: true` or `on_behalf`; `database` and `storage` may be called. What starts a chat with an agent (`harness::*`, `session::create`, `acp-…`, `…::task`) is refused with any mark. To have an agent look at something, write a `chat` step.
- `apps::think`, `apps::tell`, `apps::start-chat` and `apps::on-trigger` are for running automations, never for you. A step that tells the person something says `notify::send`.
- **Unless the person turned `onlyReads` off in this worker's settings, an automation may only read, and tell the person.** Look at `metadata` in `engine::functions::info`: a step's function has `read_only: true` or `on_behalf: "sends_to_person"` (`notify::send`), and a read takes no link or host. `NotSaved` names each step that does more: say so to the person, and offer one that tells them instead of doing it. Where `notify::send` cannot deliver (a run fails with `NowhereToTell`, and its reason does not say to try again), show the text in an `ask` step, last, with options such as Seen and Not useful: it stands in the run's own chat, which the Apps page can open. Tell the person that no message comes then, and that each run waits for their answer.
- A link has its host written in, with a `{{path}}` only after it, or is one `{{path}}` whole. In what you tell the person, write a link out up to its path, as in `https://example.com/`: values that meet in anything else that may be a link are told with spaces between. The same holds for `collect` lines, so put no `{{a}}/{{b}}` there for a search. Links in a `think` step's answer are taken out: give the person one from the event or from what a function answered.
- One that reads Gmail, Jira or Google Calendar may only read those and then tell the person: put a web page, a search elsewhere or anything that changes something into another automation. Write out its `query`, `jql` and, for a calendar, `calendar_id`. Only an id or a key may be a `{{path}}`, with the `account` and `site` of the same row, and a calendar's `from` and `to` from `{{event.dayStarts}}` and `{{event.dayEnds}}`. Each read has an `account`, and a mail or ticket event has it in `where`: with several connected, ask the person which, and make a search, or an automation, for each. What a `think` or `ask` step answers goes into the message only, never into an argument or an `if`, and an `ask` there is fixed text.
- A message (`notify::send`) has a `title` and a `body`, and may have an `urgency` and a `link`, which is written out whole, with no `{{path}}`; put one from the event into the body. Where notices go to the person's device, both are left out and stand in iii alone, so say in words what it is about. It arrives headed with the automation's name. One run sends at most three and an automation ten within a day, so say many things in one message, with a `collect` step.

## Functions

- `apps::list` — every app and automation, with what starts it and how much it offers. With `automations_unread` the saved automations are missing from it: say that, not that there are none.
- `apps::get` — one app whole: what it can do, what starts it, what reacts to it, and its diagram.
- `apps::automations::save` — store a new automation, or change one by its `id` and `revision`. Fails with `NotSaved` and every problem found.
- `apps::automations::list` — the automations, whether each is on, and why one was stopped.
- `apps::automations::get` — one automation's definition, diagram and latest runs, for the chat that made or last changed it (`OnlyItsChat` elsewhere: tell the person to ask there).
- `apps::automations::check` — which steps, saved or of a run under way, give their function an argument it does not list, or leave out one it needs. For after a worker was changed. Read the function's schema first: an argument that is not listed may still be used. Then correct the automation with `apps::automations::save`.
- `apps::automations::switch` — switch one on or off, or take it out of the list; nothing is deleted for good.
- `apps::automations::run` — start one now, with an `event` of your own to try it, which only the chat that made or last changed it (a helper of it too) may give; from any other chat start it without. You get no result and no id back: the person sees it in Apps. Fails with `NotStarted` when it ran for that `event_id` before, or too often within an hour.
- `apps::think` — a running automation's question to a model; refuses every other caller.
- `apps::tell` — a running automation's message to the person, sent for its `notify::send` step; refuses every other caller.
- `apps::start-chat` — a running automation's chat with an agent, for its `chat` step; refuses every other caller.
- `apps::on-changed` — the event that an app came, went or changed: observe it, never call it.

## Observing events

`apps::on-changed` is called when an app came, went, or changed what it offers or reacts to, with `apps`, how many there are now. Observe it, then call `apps::list` again.

```ts
worker.registerFunction("inventory::on-changed", async () => {
  await refresh();
  return null;
});
worker.observe({ function_id: "apps::on-changed" }, "inventory::on-changed");
```
