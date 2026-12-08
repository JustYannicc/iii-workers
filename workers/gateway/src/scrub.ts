// What the proxy says may name the host's files: its auth directory, an account's file (which holds
// the email) and one-time codes it echoes back. A reason is scrubbed before it leaves the worker.

/** The account a reason may name: its file on the proxy, and the label to name it by instead. */
export interface NamedAccount {
  readonly file: string;
  readonly label: string;
}

// A stretch that starts an absolute path, Unix or Windows, up to a colon, semicolon, comma, quote
// or the end of the line. A slash after a word, a colon or another slash is part of a URL or of
// "and/or", not the start of a path.
const PATH_START = /(?<![\w.~:/-])(?:[A-Za-z]:\\|\/)[^\n\r"'<>:;,]*/gu;

// A stretch that is surely a host path may hold spaces ("/srv/My Proxy/auths/…", a home folder named with a space): it is taken whole.
const HOST_PATH =
  /\.json\b|cli-proxy-api|\bauths?\b|^\/(?:Users|home|root|srv|var|opt|data)\/|^[A-Za-z]:\\/iu;

const baseName = (path: string) => path.split(/[\\/]/u).at(-1) ?? path;

const trimEnd = (text: string) => text.replace(/[\s.)\]]+$/u, "");

/**
 * A reason as it may leave the worker: an absolute path becomes [path], or the account's label when
 * it is the account's file; the file name itself becomes the label; a one-time `code=` in an
 * address becomes [code]. Without an account, only paths and codes.
 */
export const scrubReason = (reason: string, account?: NamedAccount): string => {
  const names =
    account === undefined
      ? []
      : [...new Set([account.file, baseName(account.file)])].filter(
          (name) => name !== ""
        );
  const named = (path: string) =>
    account !== undefined && names.includes(baseName(path))
      ? account.label
      : "[path]";
  const pathless = reason.replaceAll(PATH_START, (stretch) => {
    const whole = trimEnd(stretch);
    if (HOST_PATH.test(whole)) {
      return named(whole) + stretch.slice(whole.length);
    }
    const path = trimEnd(/^\S*/u.exec(stretch)?.[0] ?? "");
    return path.length < 2 ? stretch : named(path) + stretch.slice(path.length);
  });
  let text = pathless.replaceAll(
    /(?<key>[?&]code=)[^&\s"'<>]+/gu,
    "$<key>[code]"
  );
  for (const name of names) {
    text = text.replaceAll(name, account?.label ?? "");
  }
  return text;
};
