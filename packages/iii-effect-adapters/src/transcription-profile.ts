import { Effect, Schema } from "effect";

import { ProfileId, TranscriptionFailed } from "./transcription-session.ts";

const ContextText = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(16_384))
);
const Context = Schema.Struct({
  clipboard: ContextText,
  screen: ContextText,
  selection: ContextText,
});

export const CleanupInput = Schema.Struct({
  context: Schema.optionalKey(Context),
  language: Schema.optionalKey(Schema.Literals(["en", "de"])),
  profile: ProfileId,
  text: Schema.String.check(Schema.isMaxLength(100_000)),
});

export const CleanupOutput = Schema.Struct({
  source: Schema.Literals(["dictionary", "model"]),
  text: Schema.String.check(Schema.isMaxLength(100_000)),
});

interface Profile {
  readonly context: readonly (keyof typeof Context.Type)[];
  readonly model: string;
  readonly prompt: string;
}

/** All three dependencies come from the host. No model, prompt or dictionary in client input. */
export interface Cleanup {
  readonly profiles: ReadonlyMap<string, Profile>;
  readonly replace: (
    text: string,
    language: "en" | "de" | undefined
  ) => Effect.Effect<string, TranscriptionFailed>;
  readonly polish?: (request: {
    readonly model: string;
    readonly prompt: string;
    readonly text: string;
    readonly context: typeof Context.Type;
  }) => Effect.Effect<string, TranscriptionFailed>;
}

export const cleanTranscript = (
  input: typeof CleanupInput.Type,
  host: Cleanup
): Effect.Effect<typeof CleanupOutput.Type, TranscriptionFailed> =>
  Effect.gen(function* clean() {
    const profile = host.profiles.get(input.profile);
    if (!profile || !profile.model.trim()) {
      return yield* new TranscriptionFailed({ reason: "unknown_profile" });
    }
    const text = yield* host.replace(input.text, input.language);
    if (text.length > 100_000) {
      return yield* new TranscriptionFailed({ reason: "limit" });
    }
    const floor = { source: "dictionary", text } as const;
    if (!host.polish || !text.trim()) {
      return floor;
    }
    const context: Partial<Record<keyof typeof Context.Type, string>> = {};
    for (const key of profile.context) {
      const value = input.context?.[key];
      if (value !== undefined) {
        context[key] = value;
      }
    }
    const answer = yield* host
      .polish({ context, model: profile.model, prompt: profile.prompt, text })
      .pipe(
        Effect.timeout("12 seconds"),
        Effect.match({ onFailure: () => "", onSuccess: (result) => result })
      );
    return answer.trim() && answer.length <= 100_000
      ? { source: "model" as const, text: answer }
      : floor;
  });
