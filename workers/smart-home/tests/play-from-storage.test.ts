// smart-home::media::play-from-storage: it plays only on the guard's continue by the rule
// plays-from-own-storage, signs the link itself, judges the players as smart-home::media::play does,
// and keeps the key and the link off its wide event.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { Types } from "effect";
import { call, CallFailed } from "iii-effect";
import type { decide } from "iii-effect";
import { test } from "vitest";

import { playFromStorage } from "../src/contracts.ts";
import { withHome } from "../src/testing.ts";
import type { HomeOptions } from "../src/testing.ts";
import { fakeBackend, flatOf } from "./fake-backend.ts";

type Decision = typeof decide.output.Type;

// Letters no hex id, uuid or timestamp holds, so finding them means the key leaked.
const KEY = "secret-stored-key-zq";
const BUCKET = "briefings";
const SPEAKER = "fake:media_player.speaker";
const KITCHEN = "fake:media_player.kitchen";

const byRule = (rule: string): Decision => ({
  decision: "continue",
  evaluated: [`${rule}:continue`],
  reason: "listed",
  rule,
});
const THE_RULE = byRule("plays-from-own-storage");

/** A home with a second speaker, and the rules answering `answer` (no guard when undefined). */
const home = (answer?: Decision, options: HomeOptions = {}) => {
  const flat = flatOf();
  const speaker = flat.states.find(
    (each) => each.entity === "media_player.speaker"
  );
  assert.ok(speaker);
  flat.states.push(
    { ...speaker, entity: "media_player.kitchen", name: "Kitchen" },
    { ...speaker, entity: "media_player.server_room", name: "Server room" }
  );
  const asked: (typeof decide.input.Type)[] = [];
  const { fake, live } = fakeBackend("fake", flat);
  const guarded: Types.Mutable<HomeOptions> = {
    ...options,
    settings: {
      ...options.settings,
      sensitive: {
        withoutAsking: ["media_player"],
        ...options.settings?.sensitive,
      },
    },
  };
  if (answer !== undefined) {
    guarded.rules = (question) => {
      asked.push(question);
      return answer;
    };
  }
  const layer = withHome(live, guarded);
  return { asked, fake, ...layer };
};

const playing = (players: readonly string[] = [SPEAKER]) =>
  call(playFromStorage, { bucket: BUCKET, key: KEY, players: [...players] });

const BY_DEFAULT: Decision = {
  decision: "continue",
  evaluated: [],
  reason: "a default",
};

test("neither bucket nor key can be a URL", () => {
  const accepts = Schema.is(playFromStorage.input);
  const object = {
    bucket: BUCKET,
    key: "news/morning.mp3",
    players: [SPEAKER],
  };
  assert.ok(accepts(object));
  for (const address of [
    "https://example.org/clip",
    "//example.org/a",
    " file:///clip",
  ]) {
    assert.equal(accepts({ ...object, bucket: address }), false);
    assert.equal(accepts({ ...object, key: address }), false);
  }
});

test("without the guard it refuses: no rule was asked, so nothing is let through", async () => {
  const { fake, presigns, run } = home();
  const result = await run(playing());
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "NotAllowed",
    JSON.stringify(result)
  );
  assert.equal(result.failure.rule, "plays-from-own-storage");
  assert.match(result.failure.reason, /not asked/u);
  assert.deepEqual(presigns, []);
  assert.equal(fake.acted.length, 0);
});

test("a continue by another rule or by a default refuses, naming the rule and the setting", async () => {
  const tried = await Promise.all(
    [byRule("reads-go-ahead"), BY_DEFAULT].map(async (answer) => {
      const { fake, run } = home(answer);
      return { acted: fake.acted, result: await run(playing()) };
    })
  );
  for (const { acted, result } of tried) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAllowed",
      JSON.stringify(result)
    );
    assert.equal(result.failure.rule, "plays-from-own-storage");
    assert.match(result.failure.setting, /rules\.plays-from-own-storage/u);
    assert.equal(acted.length, 0);
  }
});

test("the rule's deny: the guard refuses before the handler runs", async () => {
  const { fake, run } = home({
    decision: "deny",
    evaluated: ["plays-from-own-storage:deny"],
    reason:
      "not in plays-from-own-storage's players: fake:media_player.kitchen",
    rule: "plays-from-own-storage",
  });
  const result = await run(playing([KITCHEN]));
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "denied");
  assert.match(result.failure.message, /rules\.plays-from-own-storage/u);
  assert.equal(fake.acted.length, 0);
});

test("storage permission alone cannot start playback or sign a link", async () => {
  const { fake, presigns, run } = home(THE_RULE, {
    settings: { sensitive: { withoutAsking: [] } },
  });
  const result = await run(playing());
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  assert.deepEqual(presigns, []);
  assert.deepEqual(fake.acted, []);
});

test("the rule's continue: home signs a GET link with storage and plays it on exactly those players", async () => {
  const { asked, events, fake, presigns, run } = home(THE_RULE, {
    settings: { media: { storedLinkMinutes: 90 } },
  });
  const result = await run(playing());
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.linkMinutes, 90);
  assert.deepEqual(result.success.players, [SPEAKER]);
  assert.deepEqual(presigns, [
    { bucket: BUCKET, expires_in_seconds: 5400, key: KEY, method: "GET" },
  ]);
  // The rules were asked with the call as it came: the bucket and the players they check.
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.function, "smart-home::media::play-from-storage");
  assert.deepEqual(fake.acted, [
    {
      action: "media_player.play_media",
      data: {
        media_content_id: `https://storage.example.com/${BUCKET}/${KEY}?method=GET`,
        media_content_type: "music",
      },
      target: { entities: ["media_player.speaker"] },
    },
  ]);
  // Kinds and counts only: neither the key nor the link reaches a wide event.
  const own = events.find(
    (event) => event.action === "smart-home::media::play-from-storage"
  );
  assert.ok(own);
  assert.equal(own.outcome, "success");
  for (const event of events) {
    const text = JSON.stringify(event);
    assert.equal(text.includes(KEY), false, `${String(event.action)}: key`);
    assert.equal(
      text.includes("storage.example.com"),
      false,
      `${String(event.action)}: link`
    );
  }
});

test("an arbitrary media type is judged before signing or changing volume and stays off the event", async () => {
  const { events, fake, presigns, run } = home(THE_RULE);
  const result = await run(
    call(playFromStorage, {
      bucket: BUCKET,
      key: KEY,
      players: [SPEAKER],
      type: KEY,
      volume: 0.3,
    })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "Sensitive");
  assert.deepEqual(presigns, []);
  assert.deepEqual(fake.acted, []);
  assert.equal(JSON.stringify(events).includes(KEY), false);
});

const grouped = (flat: ReturnType<typeof flatOf>) => {
  flat.states = flat.states.map((state) =>
    state.entity === "media_player.speaker"
      ? {
          ...state,
          attributes: {
            ...state.attributes,
            group_members: ["media_player.speaker", "media_player.kitchen"],
          },
        }
      : state
  );
};

for (const source of [
  "group_members",
  "media_player.play_media",
  "media_player.volume_set",
]) {
  test(`an extra player in ${source} stops both actions before signing`, async () => {
    const { fake, presigns, run } = home(THE_RULE);
    if (source === "group_members") {
      grouped(fake.flat);
    } else {
      fake.extraReach.set(source, ["media_player.kitchen"]);
    }
    const result = await run(
      call(playFromStorage, {
        bucket: BUCKET,
        key: KEY,
        players: [SPEAKER],
        volume: 0.4,
      })
    );
    assert.ok(result._tag === "Failure" && result.failure._tag === "Refused");
    assert.deepEqual(presigns, []);
    assert.deepEqual(fake.acted, []);
  });
}

test("a fully named group gets volume then playback on exactly the named players", async () => {
  const { fake, run } = home(THE_RULE);
  grouped(fake.flat);
  fake.flat.members.set("media_player.speaker", ["media_player.kitchen"]);
  const result = await run(
    call(playFromStorage, {
      bucket: BUCKET,
      key: KEY,
      players: [SPEAKER, KITCHEN],
      volume: 0.4,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    fake.acted.map(({ action, target }) => ({ action, target })),
    [
      {
        action: "media_player.volume_set",
        target: {
          entities: ["media_player.speaker", "media_player.kitchen"],
        },
      },
      {
        action: "media_player.play_media",
        target: {
          entities: ["media_player.speaker", "media_player.kitchen"],
        },
      },
    ]
  );
});

test("a player that is not a media player is not found, and nothing plays", async () => {
  const { fake, run } = home(THE_RULE);
  const result = await run(playing(["fake:light.ceiling"]));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "NotFound",
    JSON.stringify(result)
  );
  assert.equal(fake.acted.length, 0);
});

test("the rule stands in for the address only: a player the floor guards still needs a person", async () => {
  const { fake, run } = home(THE_RULE);
  const result = await run(playing(["fake:media_player.server_room"]));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "Sensitive",
    JSON.stringify(result)
  );
  assert.deepEqual(result.failure.matched, ["fake:media_player.server_room"]);
  assert.equal(fake.acted.length, 0);
});

test("a player the sensitive setting names still needs a person, and so does an announcement", async () => {
  const named = home(THE_RULE, {
    settings: { sensitive: { entities: ["*kitchen*"] } },
  });
  const result = await named.run(playing([KITCHEN]));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "Sensitive",
    JSON.stringify(result)
  );
  assert.equal(named.fake.acted.length, 0);

  const announced = home(THE_RULE);
  const announcement = await announced.run(
    call(playFromStorage, {
      announce: true,
      bucket: BUCKET,
      key: KEY,
      players: [SPEAKER],
    })
  );
  assert.ok(
    announcement._tag === "Failure" &&
      announcement.failure._tag === "Sensitive",
    JSON.stringify(announcement)
  );
  assert.equal(announced.fake.acted.length, 0);
});
