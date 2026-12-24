// The work of one read: check where the link leads, decide which way it is read, and read it.
// A link that turns out to be something else on the way (a shortener's, a page that is a video,
// a media link that is a page) is rerouted here.
import { Duration, Effect } from "effect";

import type { Kind } from "./contracts.ts";
import { unshorten } from "./fetch.ts";
import { checkAddress } from "./guard.ts";
import { Host } from "./host.ts";
import { isShortener, route } from "./link.ts";
import type { Route } from "./link.ts";
import { MEDIA_LIMIT, mediaCannot, readMedia } from "./media.ts";
import { readPost } from "./post.ts";
import { stage, step } from "./progress.ts";
import type { Reading } from "./reading.ts";
import { onLogs } from "./redact.ts";
import type { ReaderSettings } from "./settings.ts";
import { settings } from "./settings.ts";
import { Trouble } from "./trouble.ts";
import { readWeb } from "./web.ts";

/**
 * A link read as a page. When the page turns out to be a video or audio, its words are read by
 * the media tools, unless `mediaTried` says they already had the link and knew nothing there.
 */
const readPage = (url: URL, mediaTried: boolean, fresh: boolean) =>
  Effect.gen(function* readPageOrItsMedia() {
    const result = yield* readWeb(url);
    if (result._tag === "Reading") {
      return result.reading;
    }
    const { page, pageTrouble } = result;
    // What is left when the media's words cannot be had: the page's own text, said to be only
    // that, or the reason the page itself could not be read.
    // `said` is what the warning says; `why`, which may be another worker's words, only ends up in
    // a failure, which never reaches a web::fetch caller as such.
    const onlyPage = (
      why: string,
      said: string = why
    ): Effect.Effect<Reading, Trouble> =>
      page === null
        ? Effect.fail(
            pageTrouble ?? new Trouble({ message: why, reason: "failed" })
          )
        : Effect.succeed({
            ...page,
            complete: false,
            warnings: [
              ...page.warnings,
              `The page is a video or audio, and its words could not be read (${said}): this is only the text on the page.`,
            ],
          });
    if (mediaTried) {
      return yield* onlyPage(
        "the media worker knows no video or audio at this link"
      );
    }
    return yield* readMedia(result.url, false, fresh).pipe(
      Effect.map((media) =>
        page === null
          ? media
          : {
              ...media,
              notes: [
                ...media.notes,
                "The page it is on has a little text of its own, which is not included here.",
              ],
            }
      ),
      Effect.catchTag("NotMedia", () =>
        onlyPage("the media worker knows no video or audio at this link")
      ),
      Effect.catchTag("Trouble", (trouble) => {
        // A media worker that cannot read anything here says so, over a page without text of its
        // own: the caller is pointed at reader::status, not told the link holds nothing, or
        // nothing in the part the browser handed over (the one `too_large` a page fails with).
        if (
          page === null &&
          trouble.reason === "unavailable" &&
          (pageTrouble === null ||
            pageTrouble.reason === "no_text" ||
            pageTrouble.reason === "too_large")
        ) {
          return Effect.fail(trouble);
        }
        // The page's own refusal says more than the media worker's failure on the same address.
        return pageTrouble === null
          ? onlyPage(
              trouble.message,
              mediaCannot(trouble.message, trouble.reason === "unavailable")
            )
          : Effect.fail(pageTrouble);
      })
    );
  });

const readRoute = (to: Route, fresh: boolean) => {
  switch (to.way) {
    case "youtube": {
      return readMedia(to.url.href, true, fresh).pipe(
        Effect.catchTag("NotMedia", (notMedia) =>
          Effect.fail(
            new Trouble({ message: notMedia.message, reason: "failed" })
          )
        )
      );
    }
    case "media": {
      // A link that only looked like media is read as the page it is.
      return readMedia(to.url.href, false, fresh).pipe(
        Effect.catchTag("NotMedia", () => readPage(to.url, true, fresh))
      );
    }
    case "post": {
      return readPost(to.post);
    }
    case "web": {
      return readPage(to.url, false, fresh);
    }
    default: {
      return to satisfies never;
    }
  }
};

/**
 * Read the link. Every address is checked before it is opened: see guard.ts and fetch.ts. `fresh`
 * is passed on to the media worker, which keeps transcripts of its own.
 */
export const readLink = (given: URL, fresh = false) =>
  Effect.gen(function* readGivenLink() {
    const host = yield* Host;
    const current = yield* settings.get;
    yield* stage("checking the address", 2);
    yield* checkAddress(given, host.allowPrivateAddresses, host.lookUpNames);
    if (!isShortener(given)) {
      return yield* readRoute(route(given, current.mediaSites), fresh);
    }
    // A shortener's link says nothing by itself: see where it leads, then decide.
    yield* stage("following the short link", 5);
    const url = yield* step(
      "short link",
      unshorten(given),
      (led) => `leads to ${onLogs(led.href)}`
    );
    yield* checkAddress(url, host.allowPrivateAddresses, host.lookUpNames);
    return yield* readRoute(route(url, current.mediaSites), fresh);
  });

/** The longest a read may take, by the way its link is read. */
export const limitOf = (
  to: Route,
  current: ReaderSettings
): Duration.Duration => {
  const media = Duration.toSeconds(MEDIA_LIMIT);
  const page =
    current.fetchTimeoutSeconds +
    (current.browserTimeoutSeconds + current.browserSettleSeconds + 15) *
      (current.stealth ? 2 : 1) +
    240;
  if (to.way === "post") {
    return Duration.seconds(current.fetchTimeoutSeconds + 45);
  }
  // A page may turn out to be a video, so it gets the time for both.
  return Duration.seconds(to.way === "web" ? page + media : media);
};

/** What a link is known to be before anything is fetched. */
export const KIND_OF_WAY: Record<Route["way"], Kind | null> = {
  media: null,
  post: "post",
  web: null,
  youtube: "video",
};
