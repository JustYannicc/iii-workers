// The bucket is no setting: any caller of configuration::set can change one, and the bucket decides
// what is deleted. It comes from the environment (src/bucket.ts).
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const MB = 1_048_576;

// iii carries at most 64 MiB in one message, and session-manager answers a file as base64 in one:
// 47 MiB is the most that fits.
const LARGEST_MB = 47;

const from = (least: number, most: number) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: least }));

export const settings = defineSettings({
  description: "How much agents may hand on, and how long it is kept.",
  // The defaults can be looser than what a person stored, and can keep files for less time.
  wait: "10 seconds",
  schema: Schema.Struct({
    keepHours: from(1, 168)
      .annotate({
        description:
          "How long a file waits to be sent before it is deleted, checked once an hour.",
        title: "Files kept for (hours)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    maxBucketMb: from(1, 1_000_000)
      .annotate({
        description:
          "How much the files of all chats may take together before new ones are refused.",
        title: "Space for all chats (MB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
    maxChatMb: from(1, 1_000_000)
      .annotate({
        description:
          "How much the files of one chat may take together before new ones are refused, each counting as at least 1 MB.",
        title: "Space for one chat (MB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(200))),
    maxFileMb: from(1, LARGEST_MB)
      .annotate({
        description: "Refuse files larger than this.",
        title: "Largest file (MB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(45))),
  }),
});
