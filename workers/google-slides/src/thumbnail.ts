// A slide's thumbnail as bytes. Google's link to it opens the image, as the account that asked,
// for anyone holding it for 30 minutes: a credential in all but name. So the worker fetches the
// image itself and the link goes nowhere, neither in the answer, nor on the wide event, nor in a
// failure. It needs no credential, and connect could not send one there: the image is on Google's
// image host, not the API's.
import { UnexpectedAnswer } from "connect/service";
import { Context, Effect } from "effect";

const IMAGE_HOST = /(?:^|\.)googleusercontent\.com$/u;
/** The contract says this cap: change both together. */
export const MOST_BYTES = 8 * 1024 * 1024;

const unreadable = (reason: string) =>
  new UnexpectedAnswer({ reason, service: "Google Slides" });

/** How the worker reaches Google's image host: the image's bytes, or why not. */
export const ImageHost = Context.Reference<
  (url: URL) => Effect.Effect<ArrayBuffer, UnexpectedAnswer>
>("google-slides/ImageHost", {
  defaultValue: () => (url) =>
    Effect.gen(function* fetchImage() {
      const answer = yield* Effect.tryPromise({
        catch: () => unreadable("the thumbnail could not be fetched"),
        try: async (signal) => await fetch(url, { redirect: "error", signal }),
      });
      if (!answer.ok) {
        return yield* unreadable(
          `fetching the thumbnail answered ${answer.status}`
        );
      }
      return yield* Effect.tryPromise({
        catch: () => unreadable("the thumbnail could not be read"),
        try: async () => await answer.arrayBuffer(),
      });
    }),
});

/** The image at Google's link, base64-encoded; only from Google's image host, over HTTPS. */
export const imageAt = (link: string) =>
  Effect.gen(function* image() {
    const url = URL.parse(link);
    if (url?.protocol !== "https:" || !IMAGE_HOST.test(url.hostname)) {
      return yield* unreadable("the thumbnail is not on Google's image host");
    }
    const fetchFrom = yield* ImageHost;
    const bytes = yield* fetchFrom(url);
    if (bytes.byteLength > MOST_BYTES) {
      return yield* unreadable("the thumbnail is larger than 8 MB");
    }
    return Buffer.from(bytes).toString("base64");
  });
