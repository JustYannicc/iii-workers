---
name: capture
description: Check whether the engine can accept text and voice captures and observe saves by identifier.
---

# capture

Preserve the original thought before transcription or further processing.

## When to Use

Use the status call to check the protocol. Observe saves to wake a downstream intake. The person can open recent previews to read originals in the Capture console page.

## Boundaries

The original and the transcript belong to the person. Only the worker and its console page can use the content functions. An agent cannot retrieve a recording or submit text on the person's behalf. An enabled title model receives excerpts of newly saved notes through the router. Older notes require the separate history setting. Saving never starts transcription. A missing speech worker leaves the original intact.

## Functions

- `capture::status` returns protocol information without reading any captures.
- `capture::put` keeps an original once per id and rejects changed retries.
- `capture::get` reads one original by id with its title and any saved transcript. Text and transcript over 4 MiB combined require the device app.
- `capture::recent` lists bounded previews, newest first. Never treat preview text as the original.
- `capture::transcribe` returns a saved transcript or asks the configured speech worker to transcribe a short recording.
- `capture::on-saved` announces the saved id. Observe it, never call it.

## Observing events

The event carries only the id. The observer can miss an event while offline, so treat it as a hint.

```ts
worker.registerFunction("intake::received", async ({ input }) => {
  await rememberIdentifier(input.id);
  return null;
});
worker.observe(
  { function_id: "capture::on-saved", capture: ["input"] },
  "intake::received"
);
```
