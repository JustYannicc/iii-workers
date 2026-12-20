// Audio put into words in the tools' container, for media that has no captions and for files:
// yt-dlp fetches the audio (a file is copied in instead), ffmpeg decodes it, whisper.cpp
// transcribes it.
import { Effect } from "effect";

import { clock, fromWhisper } from "./captions.ts";
import { FROM_DETAILS, GUARDED, fromSite, fromTool, WORK } from "./programs.ts";
import { stage } from "./progress.ts";
import { settings } from "./settings.ts";
import type { Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";

// The languages Whisper's models know, by code. Any other code, a site's `und` or `fil` or a
// caller's `sco`, is left to the model to find out: whisper-cli ends well on a code it does not
// know, having made nothing.
const WHISPER_LANGUAGES = new Set(
  "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue".split(
    " "
  )
);

/** The language to give whisper-cli: the code asked for when it knows it, else `auto`. */
export const whisperLanguage = (language: string | null): string => {
  const base = language?.toLowerCase().split(/[-_]/u)[0] ?? "";
  return WHISPER_LANGUAGES.has(base) ? base : "auto";
};

/**
 * The audio as the speech model takes it. ffmpeg opens local files only: a downloaded "audio"
 * that is really a playlist must not make it fetch anything.
 */
export const DECODE = `ffmpeg -v error -nostdin -protocol_whitelist file -i ${WORK}/audio.* -vn -ar 16000 -ac 1 -c:a pcm_s16le ${WORK}/speech.wav`;

/** Where a file to be put into words is copied in the container. */
export const INPUT = `${WORK}/audio.input`;

export interface SpeechOptions {
  /** True: yt-dlp fetches the audio, after `details`. False: it is at INPUT already. */
  readonly fetch: boolean;
  /** The language spoken, as a code; null lets the model find out. */
  readonly language: string | null;
}

/** The audio alone where the site offers it, otherwise the smallest file that has sound. */
const fetchAudio = (session: Session) =>
  Effect.gen(function* downloadAudio() {
    yield* stage("downloading the audio");
    yield* session
      .run(
        "yt-dlp",
        [
          ...GUARDED,
          "--no-warnings",
          "--no-playlist",
          "--no-part",
          "--no-progress",
          "-N",
          "8",
          "-f",
          "bestaudio/worst/best",
          "--max-filesize",
          "2G",
          "-o",
          `${WORK}/audio.%(ext)s`,
          ...FROM_DETAILS,
        ],
        { seconds: 600 }
      )
      .pipe(
        Effect.flatMap((ran) => fromSite(ran, "Its audio could not be fetched"))
      );
    // yt-dlp ends well without a file when the audio is larger than --max-filesize.
    const got = yield* session.run("sh", ["-c", `ls ${WORK}/audio.*`], {
      seconds: 15,
    });
    if (!got.ok) {
      return yield* new Trouble({
        message:
          "Its audio was not downloaded: it is larger than 2 GB, or the site gave none.",
        reason: "too_large",
      });
    }
  });

/** Sixteen thousand samples a second in one channel is what the speech model takes. */
const decode = (session: Session) =>
  Effect.gen(function* decodeAudio() {
    yield* stage("decoding the audio");
    yield* session.run("sh", ["-c", DECODE], { seconds: 300 }).pipe(
      Effect.flatMap((ran) =>
        fromTool(ran, "Its audio could not be decoded").pipe(
          // A file that is not audio is the caller's, not the worker's failure.
          Effect.mapError((trouble) =>
            /invalid data|no audio|does not contain any stream|output file #0 does not contain/iu.test(
              trouble.message
            )
              ? new Trouble({
                  message: `${trouble.message}. It holds no sound that can be decoded.`,
                  reason: "no_text",
                })
              : trouble
          )
        )
      )
    );
  });

/**
 * The audio put into words. `known` is the length the site gave, in seconds.
 */
export const speech = (
  session: Session,
  known: number | null,
  options: SpeechOptions
) =>
  Effect.gen(function* transcribeAudio() {
    const current = yield* settings.get;
    const most = current.maxAudioMinutes * 60;
    const tooLong = (length: number) =>
      new Trouble({
        message: `It is ${clock(length)} long and has no captions. Audio is put into words up to ${clock(most)} (setting maxAudioMinutes).`,
        reason: "too_large",
      });
    if (known !== null && known > most) {
      return yield* tooLong(known);
    }
    if (options.fetch) {
      yield* fetchAudio(session);
    }
    yield* decode(session);
    const probed = yield* session.run(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        `${WORK}/speech.wav`,
      ],
      { seconds: 30 }
    );
    // Not knowing the length is not the same as no length: an empty answer is not zero seconds.
    const measured = probed.ok
      ? Number(probed.stdout.trim() || Number.NaN)
      : Number.NaN;
    const length = Number.isFinite(measured) ? measured : null;
    const heardAs = length === null ? "the audio" : clock(length);
    if (length !== null && length > most) {
      return yield* tooLong(length);
    }
    // Of unknown length, assume the longest allowed: the faster model, and time to match.
    const minutes = (length ?? known ?? most) / 60;
    // The better model for short audio; the faster one beyond, so two hours still take minutes.
    const fine = minutes <= current.fineModelMinutes;
    const model = fine ? "small" : "base";
    // Measured on eight cores: about ten seconds a minute of speech for small, four for base.
    const expected =
      Math.ceil(minutes * (fine ? 10 : 4) * (8 / current.cpus)) + 5;
    yield* stage(`putting ${heardAs} of sound into words`, expected);
    const heard = yield* session
      .run(
        "whisper-cli",
        [
          "-m",
          `/opt/whisper/ggml-${model}.bin`,
          "-f",
          `${WORK}/speech.wav`,
          "-l",
          whisperLanguage(options.language),
          "-t",
          String(current.cpus),
          "-np",
          "-oj",
          "-of",
          `${WORK}/said`,
          // The voice detector keeps music and silence from being turned into words.
          "--vad",
          "-vm",
          "/opt/whisper/ggml-silero-vad.bin",
        ],
        { seconds: Math.max(300, expected * 4) }
      )
      .pipe(Effect.flatMap((ran) => fromTool(ran, "The speech model failed")));
    const said = yield* session
      .run("cat", [`${WORK}/said.json`], { seconds: 30 })
      .pipe(
        Effect.flatMap((ran) =>
          fromTool(ran, "The speech model wrote no transcript")
        )
      );
    const made = fromWhisper(said.stdout);
    if (made.segments.length === 0) {
      return yield* new Trouble({
        message: `No speech was found in ${heardAs === "the audio" ? heardAs : `its ${heardAs}`}.`,
        reason: "no_text",
      });
    }
    return {
      ...made,
      length: length === null ? null : Math.round(length),
      model,
      ms: heard.ms,
    };
  });
