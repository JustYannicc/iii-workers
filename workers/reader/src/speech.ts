// Audio put into words in the tools' container, for media that has no captions: yt-dlp fetches
// the audio, ffmpeg decodes it, whisper.cpp transcribes it.
import { Effect } from "effect";

import { clock, fromWhisper } from "./captions.ts";
import { FROM_DETAILS, fromSite, fromTool, WORK } from "./media-programs.ts";
import { stage } from "./progress.ts";
import { settings } from "./settings.ts";
import type { Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";

/**
 * The audio put into words. Runs after `details`, in the same container. `known` is the length
 * the site gave, in seconds.
 */
export const speech = (session: Session, known: number | null) =>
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
    yield* stage("downloading the audio");
    // The audio alone where the site offers it, otherwise the smallest file that has sound.
    yield* session
      .run(
        "yt-dlp",
        [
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
    yield* stage("decoding the audio");
    // Sixteen thousand samples a second in one channel is what the speech model takes.
    yield* session
      .run(
        "sh",
        [
          "-c",
          `ffmpeg -v error -nostdin -i ${WORK}/audio.* -vn -ar 16000 -ac 1 -c:a pcm_s16le ${WORK}/speech.wav`,
        ],
        { seconds: 300 }
      )
      .pipe(
        Effect.flatMap((ran) => fromTool(ran, "Its audio could not be decoded"))
      );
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
      Math.ceil(minutes * (fine ? 10 : 4) * (8 / current.mediaCpus)) + 5;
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
          "auto",
          "-t",
          String(current.mediaCpus),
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
    const said = yield* session.run("cat", [`${WORK}/said.json`], {
      seconds: 30,
    });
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
