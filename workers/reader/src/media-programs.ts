// What yt-dlp is asked in the tools' container: the details of a video or audio, and its
// captions. Its failures are sorted into the reasons a caller can branch on.
import { Data, Effect } from "effect";

import { fromJson3, fromVtt } from "./captions.ts";
import type { Track } from "./captions.ts";
import { parseObject } from "./json.ts";
import type { Ran, Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";

/** yt-dlp knows no video or audio at this link: it is to be read as a page. */
export class NotMedia extends Data.TaggedError("NotMedia")<{
  readonly message: string;
}> {}

export const WORK = "/work";
const INFO = `${WORK}/info.json`;

// The details are kept in the container as well as printed: the later yt-dlp runs of the same
// read start from that file, which spares each of them a second lookup of the video.
const DETAILS = `yt-dlp --dump-json --skip-download --no-warnings --no-playlist "$1" > ${INFO}; status=$?; cat ${INFO}; exit $status`;

/** The arguments that make yt-dlp work on what `details` found, in place of the link. */
export const FROM_DETAILS = ["--load-info-json", INFO];

const NOT_MEDIA =
  /unsupported url|no (?:video|media) (?:formats )?found|no video could be found|unable to extract/iu;
const SITE_ERROR = /http error 5\d\d|service unavailable|bad gateway/iu;
const REFUSED =
  /sign in|not a bot|log ?in|logged[- ]in|credentials|private video|members[- ]only|confirm your age|age[- ]restricted|cookies|rate.?limit|http error 4(?:01|03|29)|forbidden|geo|not available in your country/iu;
const GONE =
  /video unavailable|has been removed|was deleted|does not exist|account .* terminated|http error 4(?:04|10)/iu;

/** Why yt-dlp gave nothing, as the reason a caller can branch on. */
const whyNot = (ran: Ran): Trouble["reason"] => {
  if (ran.timedOut) {
    return "timeout";
  }
  if (SITE_ERROR.test(ran.says)) {
    return "failed";
  }
  if (REFUSED.test(ran.says)) {
    return "refused";
  }
  return GONE.test(ran.says) ? "not_found" : "failed";
};

const checked = (
  ran: Ran,
  what: string,
  reasonOf: (ran: Ran) => Trouble["reason"]
): Effect.Effect<Ran, Trouble> =>
  ran.ok
    ? Effect.succeed(ran)
    : Effect.fail(
        new Trouble({ message: `${what}: ${ran.says}`, reason: reasonOf(ran) })
      );

/** yt-dlp's answer, or why the site gave nothing. */
export const fromSite = (ran: Ran, what: string) => checked(ran, what, whyNot);

/** A local program's answer; its failure is the reader's own, never the site's. */
export const fromTool = (ran: Ran, what: string) =>
  checked(ran, what, (failed) => (failed.timedOut ? "timeout" : "failed"));

/**
 * What the site says about the link, as yt-dlp's JSON. For a link not known to be media, a site
 * yt-dlp knows no video or audio on fails with NotMedia.
 */
export const details = (
  session: Session,
  url: string,
  youtube: boolean
): Effect.Effect<Record<string, unknown>, NotMedia | Trouble> =>
  // The link is an argument of the shell, never part of its script.
  session.run("sh", ["-c", DETAILS, "sh", url], { seconds: 150 }).pipe(
    Effect.flatMap(
      (asked): Effect.Effect<Record<string, unknown>, NotMedia | Trouble> => {
        if (!asked.ok && !youtube && NOT_MEDIA.test(asked.says)) {
          return Effect.fail(new NotMedia({ message: asked.says }));
        }
        return fromSite(
          asked,
          youtube
            ? "YouTube did not give this video"
            : "The site did not give this video or audio"
        ).pipe(
          Effect.flatMap((ran) => {
            const parsed = parseObject(ran.stdout);
            return parsed === undefined
              ? Effect.fail(
                  new Trouble({
                    message: "yt-dlp gave no details.",
                    reason: "failed",
                  })
                )
              : Effect.succeed(parsed);
          })
        );
      }
    )
  );

/** The caption track as segments. Runs after `details`, in the same container. */
export const captions = (session: Session, youtube: boolean, track: Track) =>
  Effect.gen(function* fetchCaptions() {
    // YouTube serves its own timed format; every other site's track is turned into WebVTT.
    const format = youtube
      ? ["--sub-format", "json3"]
      : ["--sub-format", "vtt/best", "--convert-subs", "vtt"];
    yield* session
      .run(
        "yt-dlp",
        [
          "--skip-download",
          "--no-warnings",
          "--no-playlist",
          track.origin === "written" ? "--write-subs" : "--write-auto-subs",
          "--sub-langs",
          track.code,
          ...format,
          "-o",
          `${WORK}/track`,
          ...FROM_DETAILS,
        ],
        { seconds: 150 }
      )
      .pipe(
        Effect.flatMap((ran) =>
          fromSite(ran, "The captions could not be fetched")
        )
      );
    const listed = yield* session.run(
      "sh",
      ["-c", `ls ${WORK}/track.* 2>/dev/null`],
      {
        seconds: 15,
      }
    );
    const file = listed.stdout
      .split("\n")
      .find((name) => name.endsWith(".json3") || name.endsWith(".vtt"));
    if (file === undefined) {
      return yield* new Trouble({
        message: `The caption track ${track.code} is listed, and nothing came back for it.`,
        reason: "failed",
      });
    }
    const read = yield* session.run("cat", [file], { seconds: 30 });
    const segments = file.endsWith(".json3")
      ? fromJson3(read.stdout)
      : fromVtt(read.stdout);
    if (segments.length === 0) {
      return yield* new Trouble({
        message: `The caption track ${track.code} came back empty.`,
        reason: "failed",
      });
    }
    return segments;
  });
