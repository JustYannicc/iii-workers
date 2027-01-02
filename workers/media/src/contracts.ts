/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// What the worker offers. The engine shows the JSON Schemas derived from these, and a worker
// that calls media::* imports this file (`import { transcript } from "media/contracts"`).
//
// Every function that touches a site can take minutes. Each one answers `status: "done"` with
// its result, or `status: "working"` after `wait_seconds`; calling again with the same input
// joins the same job. `media::on-job` tells observers each stage and the end.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

/** One thing a job tried, in order. A failed step is why a later one ran. */
export const Step = Schema.Struct({
  ms: Schema.Int,
  note: Schema.String,
  ok: Schema.Boolean,
  step: Schema.String,
});
export type Step = typeof Step.Type;

/** Why a job did not work. Callers branch on this, not on the message. */
export const Reason = Schema.Literals([
  "not_a_link",
  "blocked_address",
  "not_media",
  "not_found",
  "refused",
  "no_captions",
  "no_text",
  "too_large",
  "timeout",
  "unavailable",
  "failed",
]);
export type Reason = typeof Reason.Type;

export class MediaFailed extends Schema.TaggedError<MediaFailed>()(
  "MediaFailed",
  {
    message: Schema.String,
    reason: Reason,
    steps: Schema.Array(Step),
    /** The link, or `bucket/key` of the file, as it was given. */
    subject: Schema.String,
  }
) {}

/** A span of speech or captions, in seconds from the start. */
export const Segment = Schema.Struct({
  end: Schema.Finite,
  start: Schema.Finite,
  text: Schema.String,
});
export type Segment = typeof Segment.Type;

/** An object in iii's storage worker. */
export const StoredFile = Schema.Struct({
  bucket: Schema.String,
  key: Schema.String,
});
export type StoredFile = typeof StoredFile.Type;

/** What the site says about a video or audio. */
export const Details = Schema.Struct({
  author: Schema.NullOr(Schema.String),
  captions: Schema.Struct({
    automatic: Schema.Array(Schema.String).annotate({
      description:
        "Caption languages the site made by itself. Most are machine translations of the one spoken.",
    }),
    written: Schema.Array(Schema.String).annotate({
      description: "Caption languages someone wrote.",
    }),
  }),
  description: Schema.NullOr(Schema.String),
  duration_seconds: Schema.NullOr(Schema.Finite),
  kind: Schema.Literals(["video", "audio"]),
  language: Schema.NullOr(Schema.String).annotate({
    description: "The language spoken, when the site says.",
  }),
  live: Schema.Literals(["no", "live", "upcoming"]),
  published: Schema.NullOr(Schema.String),
  site: Schema.NullOr(Schema.String),
  thumbnail: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  url: Schema.String.annotate({
    description: "The page of the video or audio, after redirects.",
  }),
});
export type Details = typeof Details.Type;

const link = Schema.String.annotate({
  description:
    "The http(s) link of a video or audio: a page on YouTube or another site yt-dlp knows, or a media file.",
});
const waitSeconds = Schema.optionalKey(
  Schema.Finite.check(Schema.isBetween({ maximum: 3600, minimum: 0 })).annotate(
    {
      description:
        "How long to wait for the result before answering with status working. Keep it under the timeout of your own call. The default is a setting.",
    }
  )
);
const fresh = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Do it again even if a kept result or a remembered failure exists.",
  })
);
const language = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The language wanted, as a code such as en or pt-BR. Without it, the language spoken.",
  })
);

/** Fields every finished answer has. */
const finished = {
  cached: Schema.Boolean.annotate({
    description: "True when this was kept from an earlier job.",
  }),
  id: Schema.String.annotate({
    description:
      "Names this job in the worker's logs and in media::on-job. Not an input to anything.",
  }),
  status: Schema.Literal("done"),
  steps: Schema.Array(Step),
};

/** The answer while a job is still running. Call again with the same input. */
export const Working = Schema.Struct({
  elapsed_seconds: Schema.Finite,
  expected_seconds: Schema.NullOr(Schema.Finite).annotate({
    description:
      "A rough guess of the seconds the current stage still needs, when it can be told.",
  }),
  hint: Schema.String,
  id: Schema.String,
  stage: Schema.String.annotate({ description: "What the job is doing now." }),
  status: Schema.Literal("working"),
  steps: Schema.Array(Step),
});
export type Working = typeof Working.Type;

const failures =
  "It fails with MediaFailed and a reason: not_a_link, blocked_address, not_media (no video or audio at the link), not_found, refused (sign-in, bot check, private), too_large, timeout, unavailable (call media::status) or failed. A failure is remembered for a short while; pass fresh: true to try again.";
const polling =
  "It answers status done with the result, or status working when it takes longer than wait_seconds: call again at once with the same input; each call joins the same job, nothing is started twice.";

export const DetailsDone = Schema.Struct({ ...finished, details: Details });
export type DetailsDone = typeof DetailsDone.Type;

export const details = defineFunction({
  title: "Show what a video or audio link is",
  description: `What a video or audio link is: title, author, length, kind, whether it is live, and which caption languages it has. Nothing is downloaded. ${polling} ${failures}`,
  error: MediaFailed,
  id: "media::details",
  // It keeps what it read as a cache on the worker's own disk, and reaches nobody else.
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ fresh, link, wait_seconds: waitSeconds })),
  output: Schema.Union([DetailsDone, Working]),
});

const Track = Schema.Struct({
  code: Schema.String,
  origin: Schema.Literals(["written", "automatic"]),
});

export const CaptionsDone = Schema.Struct({
  ...finished,
  details: Details,
  segments: Schema.Array(Segment),
  track: Track,
});
export type CaptionsDone = typeof CaptionsDone.Type;

export const captions = defineFunction({
  title: "Get a video's captions",
  description: `The captions a video's site has, as timed segments: the written ones in the language asked or spoken, else the site's automatic ones in the language spoken. Nothing is transcribed; a video without captions fails with reason no_captions (use media::transcript). ${polling} ${failures}`,
  error: MediaFailed,
  id: "media::captions",
  // It keeps what it read as a cache on the worker's own disk, and reaches nobody else.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({ fresh, language, link, wait_seconds: waitSeconds })
  ),
  output: Schema.Union([CaptionsDone, Working]),
});

export const TranscriptDone = Schema.Struct({
  ...finished,
  details: Schema.NullOr(Details).annotate({
    description: "What the site says about it; null for a stored file.",
  }),
  language: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String).annotate({
    description: "The Whisper model used, when the words come from speech.",
  }),
  notes: Schema.Array(Schema.String),
  segments: Schema.Array(Segment),
  source: Schema.Literals(["captions", "automatic_captions", "speech"]),
  track: Schema.NullOr(Track),
  warnings: Schema.Array(Schema.String).annotate({
    description:
      "What limits trust in the words: automatic captions, or a speech model.",
  }),
});
export type TranscriptDone = typeof TranscriptDone.Type;

export const transcript = defineFunction({
  title: "Get what is said in a video or audio",
  description: `What is said in a video or audio, as timed segments: its captions where the site has them, else its audio put into words by a local Whisper model (minutes for an hour). Give a link, or a file in iii's storage worker. Check source and warnings before trusting the words. ${polling} A video without speech fails with reason no_text. ${failures}`,
  error: MediaFailed,
  id: "media::transcript",
  // It keeps what it read as a cache on the worker's own disk, and reaches nobody else.
  onBehalf: "nobody_else",
  // One object with either field, not a union: tool APIs want an object at the top. Giving
  // both, or neither, fails with not_a_link.
  input: takesOnly(
    Schema.Struct({
      file: Schema.optionalKey(
        StoredFile.annotate({
          description:
            "An audio or video file in iii's storage worker, such as one media::download put there, in a bucket the worker may read (setting fileBuckets). Give this or link.",
        })
      ),
      fresh,
      language,
      link: Schema.optionalKey(
        link.annotate({
          description:
            "The http(s) link of a video or audio. Give this or file.",
        })
      ),
      strict: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Refuse a link, or a redirect on its way, to this host or a private network even where this worker's host allows them, and start no job unless the media guard's network is held to the internet (MEDIA_CONTAINER_ARGS or a host guard through MEDIA_GUARD_SOCKET_DIR), since the media tools follow redirects of their own. It can only tighten the guard; a caller passing a link on for someone else sets it.",
        })
      ),
      wait_seconds: waitSeconds,
    })
  ),
  output: Schema.Union([TranscriptDone, Working]),
});

export const DownloadDone = Schema.Struct({
  ...finished,
  bytes: Schema.Int,
  content_type: Schema.String,
  details: Details,
  expires_at: Schema.String.annotate({
    description: "When the file will be deleted, ISO 8601.",
  }),
  file: StoredFile,
  name: Schema.String.annotate({ description: "A file name for it." }),
});
export type DownloadDone = typeof DownloadDone.Type;

export const download = defineFunction({
  title: "Download a video or its audio",
  description: `Downloads the video, or its audio alone, from a link into iii's storage worker, and answers with where it is. Get it with storage::presignUrl (method GET, a link a player can seek in) or storage::getObject in ranges. Files are deleted after a while (a setting). ${polling} ${failures}`,
  error: MediaFailed,
  id: "media::download",
  // Bounded: a read of the link's site into the person's own bucket, at most maxDownloadMb,
  // deleted after keepFileHours; it charges nothing and reaches nobody else.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      fresh,
      link,
      max_height: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 4320, minimum: 144 })
        ).annotate({
          description:
            "For video: the most lines of picture, such as 720 or 1080. Without it, the best the site offers up to the size limit.",
        })
      ),
      wait_seconds: waitSeconds,
      what: Schema.Literals(["video", "audio"]).annotate({
        description: "video: picture and sound. audio: the sound alone.",
      }),
    })
  ),
  output: Schema.Union([DownloadDone, Working]),
});

const Ability = Schema.Struct({
  ability: Schema.Literals(["site", "speech", "files", "strict"]).annotate({
    description:
      "site: details and captions. speech: speech put into words. files: downloads and stored files, through iii's storage worker. strict: transcripts with strict: true, which start only where the media guard's network is held to the internet (MEDIA_CONTAINER_ARGS or MEDIA_GUARD_SOCKET_DIR).",
  }),
  does: Schema.String,
  note: Schema.String,
  ready: Schema.Boolean,
});

export const status = defineFunction({
  title: "Check what media can do",
  description:
    "Says what the media worker can do on this engine right now: ask sites about video and audio, fetch captions, put speech into words, keep downloads in storage. Each entry says, when it is not ready, what is missing. Call it when a media function fails with reason unavailable.",
  id: "media::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ abilities: Schema.Array(Ability) }),
  readOnly: true,
});

/** A job's progress or end. Raised by the worker alone; observe it. */
const JobEvent = Schema.Struct({
  function: Schema.String.annotate({
    description:
      "The function that started the job, such as media::transcript.",
  }),
  id: Schema.String,
  message: Schema.NullOr(Schema.String).annotate({
    description: "Why it failed; null unless status is failed.",
  }),
  reason: Schema.NullOr(Reason),
  stage: Schema.String,
  status: Schema.Literals(["working", "done", "failed"]),
  subject: Schema.String.annotate({
    description: "The link, or bucket/key of the file.",
  }),
});
export type JobEvent = typeof JobEvent.Type;

export const onJob = defineFunction({
  description:
    "Raised when a media job starts a stage, and once when it ends (done or failed). Observe it to follow long jobs without polling; then call the function that started the job again for its result.",
  id: "media::on-job",
  input: JobEvent,
  output: JobEvent,
  private: true,
});
