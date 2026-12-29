// A stored file played on named media players without a person each time: home's
// smart-home::media::play-from-storage runs only on this rule's continue, so the players and buckets
// listed here are the only way it runs. Everything else is refused (deny, never hold: a call the
// agent harness makes skips every hold, never a deny). The reason names what did not match,
// never the object's key.
import { Effect, Schema } from "effect";

import { continues, defineRule, denies, skips } from "../rule.ts";

/** The one function this rule answers for: its continue means nothing to any other. */
const PLAY_FROM_STORAGE = "smart-home::media::play-from-storage";

const listed = (title: string, description: string) =>
  Schema.Array(Schema.String)
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

// What of the call the rule reads: the bucket and the players, never the key.
const decodeAsked = Schema.decodeUnknownOption(
  Schema.Struct({
    bucket: Schema.String,
    players: Schema.Array(Schema.String),
  })
);

const KITCHEN = {
  buckets: ["briefings"],
  players: ["ha:media_player.kitchen", "ha:media_player.living_room"],
};

const asked = (bucket: string, players: readonly string[]) => ({
  bucket,
  key: "morning.mp3",
  players: [...players],
});

export const playsFromOwnStorage = defineRule({
  decide: (call, { buckets, players }) => {
    if (call.function !== PLAY_FROM_STORAGE) {
      return skips;
    }
    const found = decodeAsked(call.input);
    if (found._tag === "None") {
      return denies(
        "the call does not name a bucket and players this rule can check"
      );
    }
    const { bucket, players: wanted } = found.value;
    if (!buckets.includes(bucket)) {
      return denies(
        "the bucket is missing from rules.plays-from-own-storage.buckets"
      );
    }
    if (wanted.length === 0) {
      return denies("the call names no player");
    }
    const outside = wanted.filter((player) => !players.includes(player));
    if (outside.length > 0) {
      return denies(
        `${outside.length} requested player(s) are missing from rules.plays-from-own-storage.players`
      );
    }
    return continues(
      `the bucket and all ${wanted.length} player(s) are listed in plays-from-own-storage`
    );
  },
  examples: [
    {
      call: {
        function: PLAY_FROM_STORAGE,
        input: asked("briefings", ["ha:media_player.kitchen"]),
        kind: "schedule",
      },
      expect: "continue",
      says: "With the briefings bucket and the kitchen speaker listed, a timer playing the morning briefing there goes ahead.",
      settings: KITCHEN,
    },
    {
      call: {
        function: PLAY_FROM_STORAGE,
        input: asked("briefings", ["ha:media_player.kitchen"]),
        kind: "schedule",
      },
      expect: "deny",
      says: "With nothing listed, the same timer is refused: nothing plays from storage until a person lists the players and the bucket.",
    },
    {
      call: {
        function: PLAY_FROM_STORAGE,
        input: asked("briefings", [
          "ha:media_player.kitchen",
          "ha:media_player.bedroom",
        ]),
        kind: "agent",
      },
      expect: "deny",
      says: "An agent playing it on the kitchen speaker and the bedroom one is refused: every player must be listed.",
      settings: KITCHEN,
    },
    {
      call: {
        function: PLAY_FROM_STORAGE,
        input: asked("documents", ["ha:media_player.kitchen"]),
        kind: "schedule",
      },
      expect: "deny",
      says: "A file from another bucket is refused, even on a listed player.",
      settings: KITCHEN,
    },
  ],
  functions: [PLAY_FROM_STORAGE],
  functionsMean: `Keep ${PLAY_FROM_STORAGE} here, the only function this rule decides, or no stored file plays at all.`,
  modeMeans:
    "on lets stored files play where the lists allow it, while watch only logs what this rule would say and off skips it, both stopping every stored file from playing.",
  id: "plays-from-own-storage",
  params: {
    buckets: listed(
      "Storage buckets",
      "Let files from storage buckets with exactly these names play unasked on the listed players, with an empty list refusing them all."
    ),
    players: listed(
      "Players",
      "Let stored files play unasked on players with exactly these ids, such as ha:media_player.kitchen, refusing a call that names any other player and every call when the list is empty."
    ),
  },
  title: "Play stored files on these players",
  help: "Let files from the storage buckets you list play on the players you list without asking you, whoever asks, and refuse any other bucket or player.",
  sentence:
    "A file from one of these storage buckets may be played on these media players without a person, whoever asks; any other bucket or player is refused.",
});
