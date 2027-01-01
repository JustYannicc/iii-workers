import assert from "node:assert/strict";

import { Effect, Layer, Result, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, eventText, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  add,
  approve,
  ChangeSchema,
  DictionaryRefused,
  importEntries,
  list,
  lookup,
  onChange,
  remove,
  used,
} from "../src/contracts.ts";
import type { Change } from "../src/contracts.ts";
import {
  addLive,
  approveLive,
  importLive,
  listLive,
  lookupLive,
  onChangeLive,
  removeLive,
  usedLive,
} from "../src/handlers.ts";

const PAGE = { worker: "browser:tab1" };
const SwappedSchema = Schema.Struct({ swapped: Schema.Boolean });
const AGENT = { worker: "harness" };

/** The worker on a test engine, called as `caller`; state shared between calls of one world. */
const makeWorld = (slowSwaps = false) => {
  const state: MemoryState = memoryState();
  const changes: Change[] = [];
  const events: WideEvent[] = [];
  let lostSwaps = 0;
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>,
    caller: { readonly worker: string } = PAGE
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(
        Effect.provide(
          serve(
            listLive,
            lookupLive,
            addLive,
            approveLive,
            removeLive,
            usedLive,
            importLive,
            onChangeLive
          ).pipe(
            Layer.provideMerge(
              testLayer({
                caller,
                intercept: ({ functionId, payload }, proceed) => {
                  if (functionId === onChange.id) {
                    changes.push(
                      Schema.decodeUnknownSync(ChangeSchema)(payload)
                    );
                  }
                  if (functionId === "state::compare-and-set" && slowSwaps) {
                    // A swap that takes a while, as over a real engine, so writers race.
                    return Effect.sleep("5 millis").pipe(
                      Effect.andThen(proceed),
                      Effect.tap((answer) =>
                        Effect.sync(() => {
                          if (
                            !Schema.decodeUnknownSync(SwappedSchema)(answer)
                              .swapped
                          ) {
                            lostSwaps += 1;
                          }
                        })
                      )
                    );
                  }
                  return proceed;
                },
                name: manifest.name,
                onEvent: (event) => {
                  events.push(event);
                },
                state,
              })
            )
          )
        )
      )
    );
  return { changes, events, lostSwaps: () => lostSwaps, run };
};

const ok = <A>(result: Result.Result<A, unknown>): A => {
  if (Result.isFailure(result)) {
    assert.fail(String(result.failure));
  }
  return result.success;
};

test("the person's word is active at once and applied; a version is raised with it", async () => {
  const world = makeWorld();
  const added = ok(
    await world.run(
      call(add, { replaces: ["signal box", "single box"], word: "Signalbox" })
    )
  );
  assert.equal(added.entry.status, "active");
  assert.equal(added.entry.source, "him");
  assert.equal(added.version, 1);
  const found = ok(
    await world.run(call(lookup, { text: "open single box now" }))
  );
  assert.equal(found.text, "open Signalbox now");
  assert.deepEqual(found.known, ["Signalbox"]);
  assert.deepEqual(found.corrections, [
    { from: "single box", span: [5, 15], to: "Signalbox" },
  ]);
  assert.deepEqual(world.changes, [
    { added: ["Signalbox"], removed: [], version: 1 },
  ]);
});

test("iii's command line counts as the person", async () => {
  const world = makeWorld();
  const added = ok(
    await world.run(call(add, { word: "Narrateify" }), {
      worker: "iii-cli:call",
    })
  );
  assert.equal(added.entry.status, "active");
});

test("an agent's or a device's word waits as a suggestion and is not applied until approved", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { replaces: ["narrate if i"], word: "Narrateify" }),
      AGENT
    )
  );
  const learned = ok(
    await world.run(
      call(add, { device: "mac", replaces: ["tea three"], word: "T3" }),
      AGENT
    )
  );
  assert.equal(learned.entry.source, "auto-learn:mac");
  assert.equal(learned.entry.status, "suggested");
  const before = ok(
    await world.run(call(lookup, { text: "narrate if i on tea three" }))
  );
  assert.deepEqual(before.corrections, []);
  const listed = ok(await world.run(call(list, { status: "suggested" })));
  assert.deepEqual(
    listed.entries.map((entry) => [entry.word, entry.source]),
    [
      ["Narrateify", "agent:harness"],
      ["T3", "auto-learn:mac"],
    ]
  );
  ok(await world.run(call(approve, { word: "narrateify" })));
  const after = ok(
    await world.run(call(lookup, { text: "narrate if i on tea three" }))
  );
  assert.equal(after.text, "Narrateify on tea three");
});

test("approving merges a suggestion into the word the person has, keeping what they said", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, {
        replaces: ["sig box"],
        say: { respell: "SIG-nul-box" },
        word: "Signalbox",
      })
    )
  );
  ok(
    await world.run(
      call(add, {
        replaces: ["signal blocks"],
        say: { ipa: "ˈsɪɡnəlbɒks", respell: "wrong" },
        word: "signalbox",
      }),
      AGENT
    )
  );
  const approved = ok(await world.run(call(approve, { word: "Signalbox" })));
  assert.deepEqual(approved.entry.replaces, ["sig box", "signal blocks"]);
  assert.deepEqual(approved.entry.say, {
    ipa: "ˈsɪɡnəlbɒks",
    respell: "SIG-nul-box",
  });
  const all = ok(await world.run(call(list, {})));
  assert.equal(all.entries.length, 1);
  const missing = await world.run(call(approve, { word: "Signalbox" }));
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof DictionaryRefused
  );
  assert.equal(missing.failure.reason, "not_found");
});

test("adding a word again merges into it; adding nothing new changes no version", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { languages: ["en"], replaces: ["a b"], word: "AB" })
    )
  );
  const merged = ok(
    await world.run(
      call(add, {
        languages: ["de", "EN"],
        replaces: ["A  B", "ay bee"],
        word: "ab",
      })
    )
  );
  assert.deepEqual(merged.entry.replaces, ["a b", "ay bee"]);
  assert.deepEqual(merged.entry.languages, ["en", "de"]);
  // The person's add spells the word as they last wrote it.
  assert.equal(merged.entry.word, "ab");
  const same = ok(
    await world.run(call(add, { replaces: ["a b"], word: "ab" }))
  );
  assert.equal(same.version, merged.version);
});

test("languages filter the list and the lookup; en-US reaches entries for en", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { languages: ["de"], replaces: ["hello"], word: "Hallo" })
    )
  );
  ok(await world.run(call(add, { replaces: ["sig box"], word: "Signalbox" })));
  ok(
    await world.run(
      call(add, { languages: ["en"], replaces: ["tee three"], word: "T3" })
    )
  );
  const english = ok(await world.run(call(list, { language: "en-US" })));
  assert.deepEqual(
    english.entries.map((entry) => entry.word),
    ["Signalbox", "T3"]
  );
  const german = ok(
    await world.run(call(lookup, { language: "de", text: "hello tee three" }))
  );
  assert.equal(german.text, "Hallo tee three");
});

test("since_version answers unchanged until the list changes", async () => {
  const world = makeWorld();
  const first = ok(await world.run(call(add, { word: "Signalbox" })));
  const same = ok(
    await world.run(call(list, { since_version: first.version }))
  );
  assert.deepEqual(same, {
    entries: [],
    unchanged: true,
    version: first.version,
  });
  ok(await world.run(call(add, { word: "T3" })));
  const newer = ok(
    await world.run(call(list, { since_version: first.version }))
  );
  assert.equal(newer.unchanged, false);
  assert.equal(newer.entries.length, 2);
});

test("removing a word, a suggestion or a phrase, each raising what changed", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { replaces: ["sig box", "signal blocks"], word: "Signalbox" })
    )
  );
  ok(
    await world.run(
      call(add, { replaces: ["sigbox"], word: "Signalbox" }),
      AGENT
    )
  );
  const rejected = ok(
    await world.run(call(remove, { status: "suggested", word: "signalbox" }))
  );
  assert.deepEqual(rejected.removed, ["Signalbox"]);
  const listed = ok(await world.run(call(list, {})));
  assert.deepEqual(
    listed.entries.map((entry) => entry.status),
    ["active"]
  );
  const phrase = ok(
    await world.run(call(remove, { replace: "SIGNAL blocks" }))
  );
  assert.deepEqual(phrase.removed, ["Signalbox"]);
  const word = ok(await world.run(call(remove, { word: "Signalbox" })));
  assert.equal(word.version, 5);
  assert.deepEqual(world.changes.at(-1), {
    added: [],
    removed: ["Signalbox"],
    version: 5,
  });
  const nothing = await world.run(call(remove, {}));
  assert.ok(
    nothing._tag === "Failure" && nothing.failure instanceof DictionaryRefused
  );
});

test("uses are counted for words it has, without changing the version", async () => {
  const world = makeWorld();
  const added = ok(await world.run(call(add, { word: "Signalbox" })));
  const counted = ok(
    await world.run(
      call(used, { words: ["signalbox", "Signalbox", "unknown"] })
    )
  );
  assert.equal(counted.counted, 2);
  const listed = ok(await world.run(call(list, {})));
  assert.equal(listed.version, added.version);
  assert.equal(listed.entries[0]?.uses, 2);
  assert.ok(listed.entries[0]?.last_used_at !== undefined);
});

test("an import seeds the list as one change, merging what it already has", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { replaces: ["sig box"], word: "Signalbox" })));
  const imported = ok(
    await world.run(
      call(importEntries, {
        entries: [
          { replaces: ["signal blocks"], word: "Signalbox" },
          {
            replaces: ["narrate if i"],
            say: { respell: "NARR-ate-if-eye" },
            word: "Narrateify",
          },
          { status: "suggested", word: "Maybe" },
          { word: "  " },
        ],
        source: "import:voiceink",
      })
    )
  );
  assert.deepEqual(imported, { added: 2, merged: 1, version: 2 });
  const listed = ok(await world.run(call(list, {})));
  assert.deepEqual(
    listed.entries.map((entry) => [entry.word, entry.status, entry.source]),
    [
      ["Maybe", "suggested", "import:voiceink"],
      ["Narrateify", "active", "import:voiceink"],
      ["Signalbox", "active", "him"],
    ]
  );
});

test("writers at once all land, through compare-and-set races they lose and retry", async () => {
  const world = makeWorld(true);
  ok(
    await world.run(
      Effect.all(
        ["One", "Two", "Three", "Four"].map((word) => call(add, { word })),
        { concurrency: "unbounded" }
      )
    )
  );
  assert.ok(world.lostSwaps() > 0);
  const listed = ok(await world.run(call(list, {})));
  assert.equal(listed.entries.length, 4);
  assert.equal(listed.version, 4);
});

test("words named like what every object has are words like any other", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "constructor" })));
  ok(await world.run(call(add, { word: "__proto__" })));
  ok(await world.run(call(add, { word: "toString" }), AGENT));
  assert.equal(
    ok(await world.run(call(used, { words: ["__proto__", "constructor"] })))
      .counted,
    2
  );
  const listed = ok(await world.run(call(list, {})));
  assert.deepEqual(
    listed.entries.map((entry) => [entry.word, entry.uses]),
    [
      ["__proto__", 1],
      ["constructor", 1],
      ["toString", 0],
    ]
  );
});

test("approving a suggestion for every language widens the entry it joins", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { languages: ["en"], word: "Signalbox" })));
  ok(
    await world.run(
      call(add, { languages: [], replaces: ["sig box"], word: "Signalbox" }),
      AGENT
    )
  );
  const approved = ok(await world.run(call(approve, { word: "Signalbox" })));
  assert.equal(approved.entry.languages, undefined);
});

test("an import counts a word once, however it is spelled", async () => {
  const world = makeWorld();
  const imported = ok(
    await world.run(
      call(importEntries, {
        entries: [{ word: "Alpha" }, { replaces: ["alfa"], word: "alpha" }],
      })
    )
  );
  assert.deepEqual(imported, { added: 1, merged: 0, version: 1 });
  assert.deepEqual(world.changes.at(-1)?.added, ["alpha"]);
});

test("approving, removing and importing are the person's: an agent or another worker is refused", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { replaces: ["the"], word: "X" }), AGENT));
  const attempts: readonly Effect.Effect<unknown, unknown, IIIWorker>[] = [
    call(approve, { word: "X" }),
    call(remove, { word: "X" }),
    call(importEntries, { entries: [{ replaces: ["the"], word: "X" }] }),
  ];
  const callers = [AGENT, { worker: "some-device" }, { worker: "iii-climber" }];
  const refusals = await Promise.all(
    callers.flatMap((caller) =>
      attempts.map(async (attempt) => await world.run(attempt, caller))
    )
  );
  for (const refused of refusals) {
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof DictionaryRefused
    );
    assert.equal(refused.failure.reason, "not_yours");
  }
  const found = ok(await world.run(call(lookup, { text: "the end" })));
  assert.equal(found.text, "the end");
});

test("an entry for every language stays so when a suggestion names one", async () => {
  const world = makeWorld();
  ok(
    await world.run(call(add, { replaces: ["signal box"], word: "Signalbox" }))
  );
  ok(
    await world.run(
      call(add, {
        languages: ["de"],
        replaces: ["sig box"],
        word: "Signalbox",
      }),
      AGENT
    )
  );
  const approved = ok(await world.run(call(approve, { word: "Signalbox" })));
  assert.equal(approved.entry.languages, undefined);
  const english = ok(
    await world.run(call(lookup, { language: "en", text: "signal box" }))
  );
  assert.equal(english.text, "Signalbox");
});

test("a suggestion the person's entry already covers is no suggestion, and raises nothing", async () => {
  const world = makeWorld();
  ok(
    await world.run(call(add, { replaces: ["signal box"], word: "Signalbox" }))
  );
  const again = ok(
    await world.run(
      call(add, { replaces: ["Signal  Box"], word: "signalbox" }),
      AGENT
    )
  );
  assert.equal(again.entry.status, "active");
  assert.equal(again.version, 1);
  ok(
    await world.run(call(add, { replaces: ["signal box"], word: "Signalbox" }))
  );
  assert.equal(world.changes.length, 1);
  const suggested = ok(await world.run(call(list, { status: "suggested" })));
  assert.deepEqual(suggested.entries, []);
});

test("a stored list it cannot read is refused, never overwritten", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "Signalbox" })));
  ok(
    await world.run(
      call(stateSet, {
        key: "list",
        scope: "dictionary",
        value: { entries: [{ word: 1 }], version: 7 },
      })
    )
  );
  const added = await world.run(call(add, { word: "T3" }));
  assert.ok(
    added._tag === "Failure" && added.failure instanceof DictionaryRefused
  );
  assert.equal(added.failure.reason, "unavailable");
  const listed = await world.run(call(list, {}));
  assert.ok(listed._tag === "Failure");
});

test("a removal hands back whole what it took, which adding it again brings back", async () => {
  const world = makeWorld();
  const whole = {
    languages: ["en"],
    replaces: ["signal box", "sig box"],
    say: { ipa: "ˈsɪɡnəlbɒks" },
    word: "Signalbox",
  };
  ok(await world.run(call(add, whole)));
  ok(await world.run(call(used, { words: ["Signalbox"] })));
  const before = ok(await world.run(call(list, {})));
  const phrase = ok(await world.run(call(remove, { replace: "sig box" })));
  assert.deepEqual(phrase.entries, before.entries);
  assert.equal(phrase.entries[0]?.uses, 1);
  ok(await world.run(call(add, { replaces: ["sig box"], word: "Signalbox" })));
  const word = ok(await world.run(call(remove, { word: "Signalbox" })));
  assert.deepEqual(word.entries, before.entries);
  const [gone] = word.entries;
  assert.ok(gone !== undefined);
  const { added_at: _was, uses: _counted, last_used_at: _last, ...kept } = gone;
  const { source: _who, status: _active, ...again } = kept;
  ok(await world.run(call(add, again)));
  const after = ok(await world.run(call(list, {})));
  assert.partialDeepStrictEqual(after.entries[0], kept);
});

test("a removed word's use count goes with it", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "Signalbox" })));
  ok(await world.run(call(used, { words: ["Signalbox"] })));
  ok(await world.run(call(remove, { word: "Signalbox" })));
  ok(await world.run(call(add, { word: "Signalbox" })));
  const listed = ok(await world.run(call(list, {})));
  assert.equal(listed.entries[0]?.uses, 0);
  // A suggestion is never applied, so it is never used.
  ok(await world.run(call(add, { word: "Maybe" }), AGENT));
  assert.equal(
    ok(await world.run(call(used, { words: ["Maybe"] }))).counted,
    0
  );
});

test("the person's words stay off the wide events", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { replaces: ["secret phrase"], word: "Zyxwordle" })
    )
  );
  ok(
    await world.run(
      call(add, { replaces: ["other phrase"], word: "Qwopple" }),
      AGENT
    )
  );
  ok(await world.run(call(lookup, { text: "a secret phrase here" })));
  ok(await world.run(call(approve, { word: "Qwopple" })));
  await world.run(call(approve, { word: "Qwopple" }));
  ok(await world.run(call(remove, { replace: "other phrase" })));
  ok(await world.run(call(importEntries, { entries: [{ word: "Flurbish" }] })));
  ok(await world.run(call(remove, { word: "Zyxwordle" })));
  const text = eventText(world.events);
  for (const word of [
    "Zyxwordle",
    "secret phrase",
    "Qwopple",
    "other phrase",
    "Flurbish",
  ]) {
    assert.ok(!text.includes(word), word);
  }
});

test("a word and its phrases are folded as the rule folds them: one Greek word, one entry", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "ΟΔΟΣ" })));
  ok(await world.run(call(add, { replaces: ["odos"], word: "οδοσ" })));
  const listed = ok(await world.run(call(list, {})));
  assert.equal(listed.entries.length, 1);
});

test("a lookup's words are held to the same length as its text", async () => {
  const world = makeWorld();
  const refused = await world.run(
    call(lookup, { words: ["x".repeat(100_001)] })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof DictionaryRefused
  );
  assert.equal(refused.failure.reason, "bad_input");
});

test("a change that was saved is answered as saved, even when use counts cannot be read", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(stateSet, { key: "uses", scope: "dictionary", value: { broken: 1 } })
    )
  );
  const added = ok(await world.run(call(add, { word: "Signalbox" })));
  assert.equal(added.entry.uses, 0);
  const listed = ok(await world.run(call(list, {})));
  assert.equal(listed.uses_unavailable, true);
  assert.equal(listed.entries[0]?.uses, null);
  assert.equal(listed.entries.length, 1);
});

/** Thirty distinct phrases from `from` on. */
const phrasesFrom = (from: number) =>
  Array.from({ length: 30 }, (_, index) => `phrase ${from + index}`);

test("an entry cannot grow past its limits by merging, and suggestions waiting are capped", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { replaces: phrasesFrom(0), word: "Big" })));
  const grown = await world.run(
    call(add, { replaces: phrasesFrom(30), word: "Big" })
  );
  assert.ok(
    grown._tag === "Failure" && grown.failure instanceof DictionaryRefused
  );
  assert.equal(grown.failure.reason, "bad_input");
  const many = await world.run(
    call(importEntries, {
      entries: Array.from({ length: 1001 }, (_, index) => ({
        status: "suggested" as const,
        word: `w${index}`,
      })),
    })
  );
  assert.ok(
    many._tag === "Failure" && many.failure instanceof DictionaryRefused
  );
  assert.equal(many.failure.reason, "full");
});

/** A suggestion of fifty long phrases, escaped in JSON, numbered `index`. */
const bigSuggestion = (index: number) => ({
  replaces: Array.from(
    { length: 50 },
    (_, phrase) => `\u0001${"x".repeat(90)}${index}-${phrase}`
  ),
  word: `w${index}`,
});

test("suggestions cannot take more than their room in the list, however each is shaped", async () => {
  const world = makeWorld();
  // Each such suggestion is well over 5 KiB: fifty of them pass 256 KiB. One after another, as
  // each add depends on the room the ones before took.
  const result = await world.run(
    Effect.gen(function* fill() {
      const answers = [];
      for (let index = 0; index < 60; index += 1) {
        answers.push(yield* Effect.result(call(add, bigSuggestion(index))));
      }
      return answers;
    }),
    AGENT
  );
  const refused = ok(result).find((answer) => answer._tag === "Failure");
  assert.ok(
    refused?._tag === "Failure" && refused.failure instanceof DictionaryRefused
  );
  assert.equal(refused.failure.reason, "full");
  // The person's own words still go in.
  assert.equal(
    ok(await world.run(call(add, { word: "Mine" }))).entry.status,
    "active"
  );
});

test("a refused entry is named, and a removed word's count does not live on in a suggestion", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { replaces: phrasesFrom(0), word: "Big" })));
  const grown = await world.run(
    call(add, { replaces: phrasesFrom(30), word: "Big" })
  );
  assert.ok(grown._tag === "Failure");
  assert.match(String(grown.failure), /"Big"/u);
  ok(await world.run(call(add, { word: "Signalbox" })));
  ok(await world.run(call(used, { words: ["Signalbox"] })));
  ok(
    await world.run(
      call(add, { replaces: ["sig box"], word: "Signalbox" }),
      AGENT
    )
  );
  ok(await world.run(call(remove, { status: "active", word: "Signalbox" })));
  const approved = ok(await world.run(call(approve, { word: "Signalbox" })));
  assert.equal(approved.entry.uses, 0);
});

test("a lookup for no language and one for an empty language each get their own rules, in either order", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { languages: ["de"], replaces: ["rat"], word: "Rad" })
    )
  );
  const empty = ok(
    await world.run(call(lookup, { language: "", text: "rat" }))
  );
  const any = ok(await world.run(call(lookup, { text: "rat" })));
  assert.equal(empty.text, "rat");
  assert.equal(any.text, "Rad");
  const anyAgain = ok(await world.run(call(lookup, { text: "rat" })));
  const emptyAgain = ok(
    await world.run(call(lookup, { language: "", text: "rat" }))
  );
  assert.equal(anyAgain.text, "Rad");
  assert.equal(emptyAgain.text, "rat");
});

test("approving a suggestion that names no languages keeps the word's; one for every language widens it", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { languages: ["de"], replaces: ["rat"], word: "Rad" })
    )
  );
  ok(await world.run(call(add, { replaces: ["radd"], word: "Rad" }), AGENT));
  const kept = ok(await world.run(call(approve, { word: "Rad" })));
  assert.deepEqual(kept.entry.languages, ["de"]);
  assert.equal(
    ok(await world.run(call(lookup, { language: "en", text: "rat" }))).text,
    "rat"
  );
});

test("a word added again starts with no uses, whatever a late count left", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "Foo" })));
  ok(await world.run(call(remove, { word: "Foo" })));
  // A device's count that landed after the removal.
  ok(
    await world.run(
      call(stateSet, {
        key: "uses",
        scope: "dictionary",
        value: {
          "w:foo": { last_used_at: "2026-12-20T10:00:00.000Z", uses: 1 },
        },
      })
    )
  );
  const again = ok(await world.run(call(add, { word: "Foo" })));
  assert.equal(again.entry.uses, 0);
  ok(
    await world.run(
      call(stateSet, {
        key: "uses",
        scope: "dictionary",
        value: {
          "w:bar": { last_used_at: "2026-12-20T10:00:00.000Z", uses: 3 },
        },
      })
    )
  );
  ok(await world.run(call(importEntries, { entries: [{ word: "Bar" }] })));
  const listed = ok(await world.run(call(list, { status: "active" })));
  assert.equal(listed.entries.find((entry) => entry.word === "Bar")?.uses, 0);
});

test("an empty say is no say: it changes nothing and suggests nothing", async () => {
  const world = makeWorld();
  const first = ok(await world.run(call(add, { word: "Bar" })));
  ok(await world.run(call(add, { say: {}, word: "Bar" }), AGENT));
  const again = ok(await world.run(call(add, { say: {}, word: "Bar" })));
  assert.equal(again.version, first.version);
  assert.deepEqual(
    ok(await world.run(call(list, { status: "suggested" }))).entries,
    []
  );
});

test("an active entry for every language holds no list, so a covered suggestion stays covered", async () => {
  const world = makeWorld();
  ok(
    await world.run(
      call(add, { languages: [], replaces: ["fu"], word: "Foo" }),
      AGENT
    )
  );
  const approved = ok(await world.run(call(approve, { word: "Foo" })));
  assert.equal(approved.entry.languages, undefined);
  const again = ok(
    await world.run(
      call(add, { languages: [], replaces: ["fu"], word: "Foo" }),
      AGENT
    )
  );
  assert.equal(again.version, approved.version);
  const blank = ok(await world.run(call(add, { languages: [], word: "Bar" })));
  assert.equal(blank.entry.languages, undefined);
  const same = ok(await world.run(call(add, { word: "Bar" })));
  assert.equal(same.version, blank.version);
  assert.deepEqual(
    ok(await world.run(call(list, { status: "suggested" }))).entries,
    []
  );
});

test("a suggested pronunciation the person's own would win over is no suggestion", async () => {
  const world = makeWorld();
  const mine = ok(
    await world.run(
      call(add, { say: { respell: "SIG-nul-box" }, word: "Signalbox" })
    )
  );
  const theirs = ok(
    await world.run(
      call(add, { say: { respell: "SIGNAL-box" }, word: "Signalbox" }),
      AGENT
    )
  );
  assert.equal(theirs.version, mine.version);
  assert.deepEqual(
    ok(await world.run(call(list, { status: "suggested" }))).entries,
    []
  );
  // One that adds what the person's lacks is still a suggestion.
  const ipa = ok(
    await world.run(
      call(add, { say: { ipa: "ˈsɪɡnəlbɒks" }, word: "Signalbox" }),
      AGENT
    )
  );
  assert.equal(ipa.entry.status, "suggested");
});

test("a blank language is refused: it would read as every language", async () => {
  const world = makeWorld();
  const refused = await world.run(
    call(add, { languages: [" "], word: "Gift" }),
    AGENT
  );
  assert.ok(refused._tag === "Failure");
});

test("the person's add spells their word anew; a suggestion never respells it", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { replaces: ["sig box"], word: "signalbox" })));
  ok(await world.run(call(add, { word: "SIGNALBOX" }), AGENT));
  const fixed = ok(await world.run(call(add, { word: "Signalbox" })));
  assert.equal(fixed.entry.word, "Signalbox");
  assert.deepEqual(fixed.entry.replaces, ["sig box"]);
  assert.equal(
    ok(await world.run(call(lookup, { text: "sig box" }))).text,
    "Signalbox"
  );
});

test("a blank pronunciation is refused", async () => {
  const world = makeWorld();
  const refused = await world.run(
    call(add, { say: { respell: " " }, word: "Bar" })
  );
  assert.ok(refused._tag === "Failure");
});

test("an import reports a word in the spelling the person's entry ends with", async () => {
  const world = makeWorld();
  ok(await world.run(call(add, { word: "Foo" })));
  ok(
    await world.run(
      call(importEntries, {
        entries: [
          { replaces: ["fu"], word: "FOO" },
          { replaces: ["phoo"], status: "suggested", word: "foo" },
        ],
      })
    )
  );
  assert.deepEqual(world.changes.at(-1)?.added, ["FOO"]);
});
