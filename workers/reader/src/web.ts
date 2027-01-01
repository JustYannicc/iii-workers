// A link that is not known to be video, audio or a post: fetched once, then read as what the
// bytes turn out to be. A page goes through the article extractor, and through the browser as
// well when a plain request did not give the article; a PDF or office file goes to its worker.
import { Effect, Result } from "effect";

import { decodeHtml, extract } from "./extract.ts";
import type { Extracted } from "./extract.ts";
import { fetchLink } from "./fetch.ts";
import { fileName, megabytes, readFile, sniff } from "./files.ts";
import { checkAddress } from "./guard.ts";
import { Host } from "./host.ts";
import { setKind, stage, step } from "./progress.ts";
import { plainReading } from "./reading.ts";
import type { Reading } from "./reading.ts";
import { onLogs } from "./redact.ts";
import { settings } from "./settings.ts";
import { Trouble } from "./trouble.ts";
import { Upstream } from "./upstream.ts";

interface Candidate {
  readonly via: "request" | "browser";
  readonly status: number | null;
  readonly url: string;
  readonly found: Extracted;
  /** The browser handed over only the beginning of the page. */
  readonly cutByBrowser: boolean;
}

const errorStatus = (candidate: Candidate): boolean =>
  candidate.status !== null && candidate.status >= 400;

/** The site answered with an error, or with something that stands in front of the page. */
const turnedAway = (candidate: Candidate): boolean =>
  candidate.found.wall !== null || errorStatus(candidate);

const better = (a: Candidate, b: Candidate): Candidate => {
  if (turnedAway(a) !== turnedAway(b)) {
    return turnedAway(a) ? b : a;
  }
  return b.found.words > a.found.words ? b : a;
};

const describe = (candidate: Candidate) =>
  `HTTP ${candidate.status ?? "?"}, ${candidate.found.words} words${candidate.found.wall === null ? "" : `, behind a ${candidate.found.wall}`}${candidate.cutByBrowser ? ", cut off" : ""}`;

/** Why the site's answer is not the page, by what it answered. */
const refusal = (answer: {
  readonly url: string;
  readonly status: number | null;
  readonly wall: Extracted["wall"];
}): Trouble => {
  const site = new URL(answer.url).hostname;
  const { status, wall } = answer;
  if (wall !== null) {
    return new Trouble({
      message: `${site} shows a ${wall} in place of what the link points at, and the reader did not get past it.`,
      reason: "refused",
    });
  }
  if (status === 404 || status === 410) {
    return new Trouble({
      message: `${site} says there is nothing at this address (HTTP ${status}).`,
      reason: "not_found",
    });
  }
  return status !== null && status >= 500
    ? new Trouble({
        message: `${site} answered with an error of its own (HTTP ${status}). It may work later.`,
        reason: "failed",
      })
    : new Trouble({
        message: `${site} refused the request (HTTP ${status}).`,
        reason: "refused",
      });
};

/** The page as the browser worker renders it. Where the browser ended up is checked too. */
const render = (url: string, stealth: boolean) =>
  Effect.gen(function* renderPage() {
    const upstream = yield* Upstream;
    const host = yield* Host;
    const current = yield* settings.get;
    yield* stage(
      stealth
        ? "opening the page in a stealthy browser"
        : "opening the page in a browser",
      current.browserSettleSeconds + 5
    );
    const rendered = yield* upstream.render({
      seconds: current.browserTimeoutSeconds,
      settleSeconds: current.browserSettleSeconds,
      stealth,
      url,
    });
    if (URL.canParse(rendered.url)) {
      yield* checkAddress(
        new URL(rendered.url),
        host.allowPrivateAddresses,
        host.lookUpNames
      );
    }
    const found = yield* extract(rendered.html, rendered.url);
    return {
      cutByBrowser: rendered.truncated,
      found,
      status: rendered.status,
      url: rendered.url,
      via: "browser",
    } satisfies Candidate;
  });

/**
 * Whether the browser got the page, and never the whole of it. Few words from a plain request may
 * then not be all of the page; one whole look at it says they are.
 */
const onlyCut = (opened: readonly Candidate[]): boolean =>
  opened.length > 0 && opened.every((candidate) => candidate.cutByBrowser);

/** Why a page that was opened gives no text. */
const wordless = (cut: boolean): Trouble =>
  cut
    ? new Trouble({
        message:
          "The browser hands over only the first 64 KB of a page, and this one has no text in them.",
        reason: "too_large",
      })
    : new Trouble({
        message: "The page holds no text the reader could find.",
        reason: "no_text",
      });

/** What limits trust in a page's text. */
const warningsOf = (
  { found, via }: Candidate,
  read: {
    readonly browserFailed: boolean;
    readonly cut: boolean;
    readonly thin: boolean;
  }
): string[] => {
  const warnings: string[] = [];
  if (read.cut) {
    warnings.push(
      via === "browser"
        ? "The page was cut off at the 64 KB the browser hands over."
        : `Only ${found.words} words came from a plain request, and the browser handed over only the first 64 KB: this may not be the whole page.`
    );
  } else if (read.thin) {
    warnings.push(
      read.browserFailed
        ? `Only ${found.words} words came from a plain request, and the browser could not open the page: this is likely not the whole page.`
        : `Only ${found.words} words were found on the page. It may be this short, or it may need a sign-in or scripts the reader could not run.`
    );
  }
  if (found.paywalled) {
    warnings.push(
      "The publisher marks this as not free to read: the text is likely only the part shown before the paywall."
    );
  }
  return warnings;
};

/** The article of a page: from the plain request, or from the browser when that gave too little. */
const fromPage = (first: Candidate) =>
  Effect.gen(function* readPage() {
    const current = yield* settings.get;
    const short = (candidate: Candidate) =>
      turnedAway(candidate) || candidate.found.words < current.minWords;

    let best = first;
    let browserFailed: string | null = null;
    /** What the browser got of the page itself, not of something in front of it. */
    const opened: Candidate[] = [];
    if (short(first) && current.useBrowser) {
      for (const stealth of current.stealth ? [false, true] : [false]) {
        if (!short(best)) {
          break;
        }
        const tried = yield* step(
          stealth ? "browser::stealthy-fetch" : "browser::dynamic-fetch",
          render(first.url, stealth),
          describe
        ).pipe(Effect.result);
        if (Result.isSuccess(tried)) {
          best = better(best, tried.success);
          browserFailed = null;
          if (!turnedAway(tried.success)) {
            opened.push(tried.success);
          }
        } else if (tried.failure.reason === "blocked_address") {
          return yield* tried.failure;
        } else {
          browserFailed = tried.failure.message;
          if (tried.failure.reason === "unavailable") {
            break;
          }
        }
      }
    }

    const { found } = best;
    if (turnedAway(best)) {
      return yield* refusal({
        status: best.status,
        url: best.url,
        wall: best.found.wall,
      });
    }
    const thin = found.words < current.minWords;
    const cut = best.cutByBrowser || (thin && onlyCut(opened));
    if (found.words === 0) {
      return yield* wordless(cut);
    }
    return {
      found,
      reading: {
        ...plainReading("page", best.url, found.markdown),
        author: found.author,
        complete: !(cut || (thin && browserFailed !== null)),
        description: found.description,
        language: found.language,
        notes: best.via === "browser" ? ["Read in a browser."] : [],
        paywalled: found.paywalled,
        published: found.published,
        site: found.site,
        title: found.title,
        warnings: warningsOf(best, {
          browserFailed: browserFailed !== null,
          cut,
          thin,
        }),
      } satisfies Reading,
    };
  });

/**
 * What a page with enough words of its own says beside a video or audio: its text is whole, so it
 * is complete and kept, but nobody listened to the recording.
 */
const RECORDING_UNREAD =
  "The page says it has a video or audio. This is only the page's text: what is said in the recording was not read. To know it, read the recording's own link.";

/** What reading a web link gave: the reading, or word that the page is a video or audio. */
export type WebResult =
  | { readonly _tag: "Reading"; readonly reading: Reading }
  | {
      readonly _tag: "Media";
      readonly url: string;
      /** The page's own text, when it has any, for when the media tools give nothing. */
      readonly page: Reading | null;
      /** Why the page itself could not be read, when it could not. */
      readonly pageTrouble: Trouble | null;
    };

const read = (reading: Reading): WebResult => ({ _tag: "Reading", reading });

export const readWeb = (url: URL) =>
  Effect.gen(function* readWebLink() {
    const current = yield* settings.get;
    yield* stage("fetching the link", current.fetchTimeoutSeconds);
    const fetched = yield* step(
      "web::fetch",
      fetchLink(url, {
        accept:
          "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8",
        maxBytes: Math.round(current.maxDownloadMb * 1024 * 1024),
        seconds: current.fetchTimeoutSeconds,
      }),
      (got) =>
        `HTTP ${got.status}, ${got.contentType || "no content type"}, ${megabytes(got.bytes.length)}${got.truncated ? ", cut off" : ""}${got.url === url.href ? "" : `, from ${onLogs(got.url)}`}`
    );
    // A reading says which addresses the link led through before the one that answered.
    const done = (reading: Reading): WebResult => {
      // The address that answered the fetch is on the way too when the browser moved on from it.
      const chain =
        reading.url === fetched.url
          ? fetched.hops
          : [...fetched.hops, fetched.url];
      return read(
        chain.length === 0 ? reading : { ...reading, redirects: chain }
      );
    };
    const site = new URL(fetched.url).hostname;
    const what = sniff(fetched);
    if (what === "media") {
      return {
        _tag: "Media",
        page: null,
        pageTrouble: null,
        url: fetched.url,
      } satisfies WebResult;
    }
    if (what !== "html" && fetched.status >= 400) {
      // An error that is not even a page: there is nothing to try a browser on.
      return yield* refusal({
        status: fetched.status,
        url: fetched.url,
        wall: null,
      });
    }
    if (what === "pdf" || what === "document") {
      return done(yield* readFile(what, fetched));
    }
    if (what === "unknown") {
      return yield* new Trouble({
        message: `This is a file of a kind the reader has no way to read (${fetched.contentType || "no content type given"}).`,
        reason: "failed",
      });
    }
    const body = decodeHtml(fetched.bytes, fetched.contentType);
    if (what === "text") {
      yield* setKind("text");
      if (body.trim() === "") {
        return yield* new Trouble({
          message: "The link answered with nothing.",
          reason: "no_text",
        });
      }
      return done({
        ...plainReading("text", fetched.url, body),
        complete: !fetched.truncated,
        site,
        title: fileName(fetched.url, site),
        warnings: fetched.truncated
          ? ["The text was cut off at the download limit."]
          : [],
      });
    }
    yield* setKind("page");
    const found = yield* extract(body, fetched.url);
    const page = yield* fromPage({
      cutByBrowser: false,
      found,
      status: fetched.status,
      url: fetched.url,
      via: "request",
    }).pipe(Effect.result);
    // A page that says it is a video and has next to nothing to read: the words are in the video.
    if (
      found.media &&
      (Result.isFailure(page) || page.success.found.words < current.minWords)
    ) {
      return {
        _tag: "Media",
        page: Result.isSuccess(page) ? page.success.reading : null,
        pageTrouble: Result.isFailure(page) ? page.failure : null,
        url: fetched.url,
      } satisfies WebResult;
    }
    if (Result.isFailure(page)) {
      return yield* page.failure;
    }
    // The browser may have found the recording where the plain request did not.
    const recording = found.media || page.success.found.media;
    const reading = recording
      ? {
          ...page.success.reading,
          warnings: [...page.success.reading.warnings, RECORDING_UNREAD],
        }
      : page.success.reading;
    return done(
      fetched.truncated
        ? {
            ...reading,
            complete: false,
            warnings: [
              ...reading.warnings,
              "The page was cut off at the download limit.",
            ],
          }
        : reading
    );
  });
