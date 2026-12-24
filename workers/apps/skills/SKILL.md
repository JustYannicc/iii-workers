---
name: apps
description: >-
  Tells what apps and automations are on this engine, what each can do, what starts it and what reacts to it. Use it when somebody asks what they have, what an app does, when something runs, or what would be affected by a change.
---

# apps

One place that says what is on the engine in plain words: each worker as an app, with its tools, schedules, web addresses, events and the apps that react to them, and each automation with its steps. It reads what is registered and changes nothing.

## When to Use

- Somebody asks which apps or automations they have, or what one of them does.
- Finding out what starts an app: a schedule and its next time, a web address, another app's event.
- Finding out who reacts to an app's event before changing or removing the app.
- Explaining an automation step by step, with what each step calls.

## Boundaries

- It shows and does not act: it cannot install, start, stop or change an app.
- For a function's exact arguments, read its schema on the engine; a tool here has only its description.
- It says what is set up, never what ran or failed.
- A part an app does not have is an empty list. A step names only the calls it declares.

## Functions

- `apps::list` — every app with one sentence, its kind (`app` or `automation`), whether it is part of iii, and counts of its tools, events, schedules, web addresses and reactions. Start here for the name `apps::get` takes.
- `apps::get` — everything about one app. A name that is not on the engine fails with `AppNotFound`.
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
