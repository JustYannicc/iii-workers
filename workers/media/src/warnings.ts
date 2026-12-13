// What the media worker says in a warning, held to its own words, for itself and for the reader,
// which passes the media worker's warnings on.

const UNFETCHED = "It lists captions, and they could not be fetched";
const MADE_FROM_AUDIO = " The transcript was made from the audio";

/**
 * A warning without the tool's words a media worker from before put in brackets after "It lists
 * captions, and they could not be fetched", which a transcript kept for up to a year may still
 * carry. Found by position, never by a pattern over the warning, so any length costs one pass.
 */
export const withoutToolWords = (warning: string): string => {
  const start = warning.indexOf(`${UNFETCHED} (`);
  if (start === -1) {
    return warning;
  }
  const tail = warning.indexOf(MADE_FROM_AUDIO, start);
  const close = warning.lastIndexOf(
    ").",
    tail === -1 ? warning.length : tail - 2
  );
  if (close < start) {
    return warning;
  }
  return `${warning.slice(0, start + UNFETCHED.length)}.${warning.slice(close + 2)}`;
};

/** A caption track's language code as yt-dlp gives it, when it is one (`en`, `pt-BR`, `zh-Hans`). */
const TRACK_CODE = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8}){0,3}$/u;

/** A site's caption track code fit to name in a warning, or nothing when it is not one. */
export const trackCode = (code: string): string | null =>
  TRACK_CODE.test(code) ? code : null;
