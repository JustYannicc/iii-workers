// What the worker offers. The engine shows the JSON Schemas derived from these, and a worker
// that calls narration::batch imports this file (`import { batch } from "narration/contracts"`).
//
// A batch is one voice for every clip: on a failure the whole batch moves down the preset's
// chain, or fails, as the preset says; never some clips in one voice and some in another.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

/** Why a clip did not render. Callers branch on this, not on the message. */
export const ReasonSchema = Schema.Literals([
  "quota",
  "key",
  "provider_down",
  "bad_text",
  "unmeasurable",
  "too_large",
  "storage",
  "timeout",
  "failed",
]).annotate({
  description:
    "quota: the account is out of characters or rate-limited. key: the provider refused the key. provider_down: no provider for the model answered. bad_text: the provider refused the text. unmeasurable: the audio came back in a form whose length cannot be read. too_large: one clip's audio is over 10 MiB. storage: the file could not be kept in iii's storage worker. timeout: the batch ran past its time. failed: anything else.",
});
export type Reason = typeof ReasonSchema.Type;

/** Why a batch was refused before anything was rendered. */
export class NarrationRefused extends Schema.TaggedError<NarrationRefused>()(
  "NarrationRefused",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "bad_input",
      "no_voice",
      "presets_unavailable",
      "unknown_preset",
      "unknown_job",
      "unavailable",
    ]),
  }
) {}

const ClipId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
).annotate({
  description:
    "The clip's name, unique in the batch: letters, digits, - and _, up to 64. It names the file.",
});

export const Clip = Schema.Struct({
  id: ClipId,
  text: Schema.String.annotate({
    description:
      "What the clip says: one script line. Audio tags in square brackets are passed to the voice and are not words.",
  }),
});

/** An object in iii's storage worker. */
export const StoredFile = Schema.Struct({
  bucket: Schema.String,
  key: Schema.String,
});

const Word = Schema.Struct({
  end: Schema.Finite,
  start: Schema.Finite,
  text: Schema.String,
});

export const ClipResultSchema = Schema.Struct({
  cached: Schema.Boolean.annotate({
    description:
      "True when this clip was rendered for an earlier answer (a joined or repeated batch): its characters_billed was reported then and is not spent again.",
  }),
  characters_billed: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "What the provider billed for this clip, as it said. Absent means unknown, not zero.",
    })
  ),
  duration_secs: Schema.Finite.annotate({
    description:
      "How long the file plays, as iii's model router gives it: the provider's own figure, else read from the audio. Nothing is trimmed, padded or levelled.",
  }),
  id: ClipId,
  mime: Schema.String,
  model: Schema.String,
  object: StoredFile,
  provider: Schema.String,
  voice: Schema.String,
  words: Schema.optionalKey(
    Schema.Array(Word).annotate({
      description:
        "The clip's words (its text split on whitespace, tags and tokens with no letter or digit left out), each with its start and end in seconds from the clip's start. Absent when the provider gave none or not exactly those words; words_note says which.",
    })
  ),
  words_note: Schema.optionalKey(Schema.String),
});
export type ClipResult = typeof ClipResultSchema.Type;

const ClipFailureSchema = Schema.Struct({
  id: ClipId,
  message: Schema.String,
  reason: ReasonSchema,
});
export type ClipFailure = typeof ClipFailureSchema.Type;

/** One voice of the chain the batch tried, and what it cost. */
const AttemptSchema = Schema.Struct({
  characters_billed: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "Characters billed for the clips this voice rendered, summed; absent unless the provider said it for every one.",
    })
  ),
  failed: Schema.Array(ClipFailureSchema),
  model: Schema.String,
  provider: Schema.optionalKey(Schema.String),
  rendered: Schema.Int.annotate({
    description:
      "Calls this voice was billed for, for all anyone knows: clips it rendered, kept or not, and calls a cut-short batch sent that had not answered (then characters_billed is left out).",
  }),
});
export type Attempt = typeof AttemptSchema.Type;

const job = Schema.String.annotate({
  description:
    "Names the batch: the same clips, voice, language, format and words give the same job. Call again with it to join.",
});
const preset = Schema.optionalKey(
  Schema.String.annotate({ description: "The preset the batch used." })
);

const usedDefaultLanguage = Schema.optionalKey(
  Schema.Literal(true).annotate({
    description:
      "The requested language had no matching voice preset, so the default language's preset was used.",
  })
);

export const WorkingSchema = Schema.Struct({
  used_default_language: usedDefaultLanguage,
  done: Schema.Int.annotate({
    description:
      "Clips the voice being tried has rendered so far; it starts again from 0 when the batch falls back.",
  }),
  job,
  status: Schema.Literal("working"),
  total: Schema.Int,
});

export const DoneSchema = Schema.Struct({
  used_default_language: usedDefaultLanguage,
  attempts: Schema.Array(AttemptSchema),
  cached: Schema.Boolean.annotate({
    description:
      "True when this answer was given before: nothing in it is billed again, and characters_billed is left out of its clips and attempts.",
  }),
  clips: Schema.Array(ClipResultSchema).annotate({
    description:
      "The requested clips in input order. Attempts refer to the whole batch.",
  }),
  next_offset: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "Pass as offset with job for the next page of clips. Absent on the last page.",
    })
  ),
  words_omitted: Schema.optionalKey(Schema.Literal(true)),
  fell_back: Schema.Boolean.annotate({
    description:
      "True when the preset's first voice failed and the whole batch was rendered by a later one.",
  }),
  job,
  preset,
  status: Schema.Literal("done"),
});
export type Done = typeof DoneSchema.Type;

export const FailedSchema = Schema.Struct({
  used_default_language: usedDefaultLanguage,
  attempts: Schema.Array(AttemptSchema),
  cached: Schema.Boolean.annotate({
    description:
      "True when this answer was given before: its attempts carry no billed characters then.",
  }),
  failed: Schema.Array(ClipFailureSchema).annotate({
    description:
      "The clips that failed on the last voice tried, each with why. Nothing of the batch is kept.",
  }),
  job,
  message: Schema.String,
  preset,
  status: Schema.Literal("failed"),
});
export type Failed = typeof FailedSchema.Type;

export const batch = defineFunction({
  title: "Turn a script into audio clips",
  description:
    "Renders script lines as audio files in iii's storage worker, one clip per line in one voice, each with its length and, where the provider gives them, its word times. Give a preset (or a voice and model, or a language whose preset is used). Answers status done with clips in input order (limit and offset for a page, include_words false to hide word times without changing the job), status working after wait_seconds (call again with the job, or the same input, to join; nothing is rendered twice), or status failed naming the clips and why. On a failure the whole batch falls back down the preset's chain or fails, as the preset says; fell_back tells which. It fails with NarrationRefused for bad input, no voice, an unknown preset or job, or presets on a voice worker without them.",
  error: NarrationRefused,
  id: "narration::batch",
  input: takesOnly(
    Schema.Struct({
      clips: Schema.optionalKey(
        Schema.Array(Clip).annotate({
          description: "The lines, in order. Give this, or job to join.",
        })
      ),
      format: Schema.optionalKey(
        Schema.Literals(["mp3", "wav", "opus"]).annotate({
          description:
            "The audio wanted; mp3 when absent. Providers answer with what they can, said in each clip's mime.",
        })
      ),
      fresh: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Render again even when this batch was rendered before. It is billed again.",
        })
      ),
      include_words: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Return word times when available. False hides them in this answer only.",
        })
      ),
      limit: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "Maximum clips to return. Defaults to all.",
        })
      ),
      offset: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
          description:
            "Clips to skip. For another page pass next_offset and job without clips.",
        })
      ),
      job: Schema.optionalKey(
        Schema.String.annotate({
          description: "A job an earlier call answered with: join it.",
        })
      ),
      language: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The language spoken, a code such as en or de. Without preset or voice, its preset in the voice worker's settings is used.",
        })
      ),
      model: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "With voice: the speech model, an id from router::models::list.",
        })
      ),
      preset: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "A preset of the voice worker (voice::presets::list): its chain of voices and what to do when one fails.",
        })
      ),
      voice: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "A voice as its provider names it, instead of a preset. One voice, no fallback.",
        })
      ),
      wait_seconds: Schema.optionalKey(
        Schema.Finite.check(
          Schema.isBetween({ maximum: 3600, minimum: 0 })
        ).annotate({
          description:
            "How long to wait before answering status working. Keep it under your own call's timeout. The default is a setting.",
        })
      ),
      words: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Ask the provider for word times when rendering. Changing this with clips changes the job. Use include_words to hide them instead.",
        })
      ),
    })
  ),
  // It writes the clips into the person's own bucket. The speech is the deployment's cost through
  // iii's router, as model tokens are, not a purchase in the person's name; it reaches nobody.
  onBehalf: "nobody_else",
  output: Schema.Union([DoneSchema, WorkingSchema, FailedSchema]),
});

/** A batch started or ended. What identifies it, never its text or its voice. */
export const JobEventSchema = Schema.Struct({
  clips: Schema.Int,
  failed: Schema.Array(Schema.String).annotate({
    description: "Ids of the clips that failed, when status is failed.",
  }),
  fell_back: Schema.Boolean,
  job: Schema.String,
  preset: Schema.NullOr(Schema.String),
  render: Schema.String.annotate({
    description:
      "Names this render of the job: a job rendered again (fresh, a retry, a removed file) has a new one. Dedupe on job and render.",
  }),
  status: Schema.Literals(["working", "done", "failed"]),
});
export type JobEvent = typeof JobEventSchema.Type;

export const onJob = defineFunction({
  description:
    "Raised when a narration batch starts and once when it ends (done or failed). Observe it to follow a batch without polling, then call narration::batch with its job for the clips.",
  id: "narration::on-job",
  input: JobEventSchema,
  output: JobEventSchema,
  private: true,
});
