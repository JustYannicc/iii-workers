---
name: dictionary
description: >-
  The person's own words: spellings, what speech recognisers mishear them as, and how to say them. Reach for it to fix names and terms in dictated or transcribed text, to check spelling of the person's words, or to suggest a word they use that the list lacks.
---

# dictionary

One list of the person's words, shared by dictation, spelling checks and speech. Each entry is a word as it is spelled, the phrases a recogniser hears instead (`replaces`), how to say it (`say`), and the languages it belongs to. The person's own entries are `active` and applied; what devices and agents learn waits as `suggested` until the person approves it.

## When to Use

- Fixing names and terms in text that came from speech: `dictionary::lookup` with the text gives it corrected, with each correction.
- Checking which of the person's words a text holds, in their spelling (`known`).
- Suggesting a word the person uses that is missing, or a mishearing of one: `dictionary::add` (it waits for their approval).
- Keeping a copy on a device: `dictionary::list` with `since_version`, refreshed on `dictionary::on-change`.

## Boundaries

When `uses_unavailable` is true, the dictionary is still readable. Active words have `uses: null` because their counts could not be read. A zero is a known count.

- Only active entries are applied; a suggestion changes nothing until the person approves it on the console page.
- Approving, removing and importing are the person's, not an agent's.
- Matching is exact (whole words, any case, longest phrase first); it does not guess at words that merely sound alike.
- It holds words, not secrets; but they are the person's, and stay off logs.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.

## Functions

- `dictionary::list` — every entry, its status and uses, and the version; `since_version` answers `unchanged` when nothing changed; filter by `status` or `language`.
- `dictionary::lookup` — apply the active words to `text` or `words`: the corrected text, the corrections with spans, and the person's words found.
- `dictionary::add` — add a word or merge into it; from an agent or a `device` it is a suggestion. Fails with `DictionaryRefused` for an empty word.
- `dictionary::approve` — make a suggestion active (the person's, on the page). Fails with `not_found` when there is none.
- `dictionary::remove` — remove a word, only its suggestion (`status`), or one replacement phrase (`replace`); `entries` is what they were, to add again (`word`, `replaces`, `say`, `languages`).
- `dictionary::used` — count that a device applied words, so hints can be capped by use.
- `dictionary::import` — seed the list from a reviewed export, as one change.
- `dictionary::on-change` — the change event: observe it, never call it (only dictionary does).

## Observing events

`dictionary::on-change` is raised on each change with the new `version` and the words `added` and `removed`. A device that keeps a copy observes it and asks `dictionary::list` with `since_version`; it also asks when it reconnects, since an observer that was away misses the event.

```ts
worker.registerFunction("phone::on-dictionary", async ({ input }) => {
  const fresh = await worker.call({
    function_id: "dictionary::list",
    payload: { since_version: cachedVersion },
  });
  return null;
});
worker.observe(
  { function_id: "dictionary::on-change", capture: ["input"] },
  "phone::on-dictionary"
);
```
