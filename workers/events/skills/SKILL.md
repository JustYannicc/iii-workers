---
name: signalbox-events
description: >-
  Finds wide events on the engine by any field (an order number, an account, a link, a failure) and gives each event's trace id, for going from something known to what happened.
---

# signalbox-events

Every function call on an engine whose workers use `iii-effect` leaves one wide event: everything that call learned, with its outcome and its trace id. The engine keeps only the newest of them for an hour and can list them by trace, time and severity, so the question "what happened to order 1042" has no answer there. This worker stores every wide event as it arrives and answers that question: `events::search` finds events by what is known about them, and each one carries the trace id that `engine::traces::tree` turns into the whole call chain.

Events are kept in a file the worker owns, for the days and up to the size its settings say. A search looks newest first and stops at a time budget; an answer that stopped early says so and how to continue.

## When to Use

- Something went wrong, or needs explaining, and you know a value of it: an order number, an email address, a link, an id, a piece of an error message. Search with `equals` or `contains` and no `field`.
- You want the failures of one function, the slow calls of a worker, or everything in a time window: combine conditions on `iii.function`, `iii.worker` (the worker's name as the engine lists it), `outcome`, `durationMs` with `from` and `to`.
- The question is how many, or which most: `events::count` with the same conditions, grouped by a field.
- You have one event and want the rest of its story: search `traceId` for every wide event of the chain, or call `engine::traces::tree` with the event's `trace` for the spans.
- You do not know what fields exist: `events::fields` lists them with their most common values.
- A search came back empty and should not have: `events::status` says what is stored, since when, and what was lost.

## Boundaries

- Only wide events are stored: records marked `evlog.wide_event` with a JSON object as their body. Ordinary log lines stay in `engine::logs::list`, spans in `engine::traces::*`.
- It finds and counts events; it does not chart them, average a number, or sort by anything but time.
- An empty answer with `hints` means the question was probably wrong (a field no event has, a value in another case): read the hints before concluding nothing happened.
- Events from before the worker first ran, older than its retention, or emitted while it was away and already gone from the engine's recent logs are not there. Its own events (one per search) are never stored. A session's own event exists only once the session has ended.
- Fields its `neverStore` setting names (passwords, tokens, cookies by default) are removed before storing and cannot be searched. Everything else a handler put on an event is stored as it is and readable by any caller of these functions.
- `equals` is exact and case-sensitive; `contains` ignores case and sees the first 256 characters of a value. `atLeast` and `atMost` compare numbers only.
- Do not call `signalbox-events::on-log` or `signalbox-events::on-config-change`: the engine calls them.

## Functions

- `events::search` — find stored wide events by field equals, contains, number range, presence and time, combined; newest first, paged with `next`.
- `events::count` — how many events match the same kind of conditions, and which values of one field they hold.
- `events::fields` — list the fields that can be searched, most used first, with each one's most common values.
- `events::session` — a session's own event and the invocation events that touched it, from the session id every event carries under `sessions`; also the ids of the session it continues and of the one that continues it.
- `events::status` — how much is stored and since when, the limits, and what the recorder stored, skipped and lost.
