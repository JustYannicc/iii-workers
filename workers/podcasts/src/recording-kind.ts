// What kind of recording a host sent, and how its file ends.
import nodePath from "node:path";

const ENDINGS = new Map([
  ["application/ogg", "ogg"],
  ["audio/aac", "aac"],
  ["audio/flac", "flac"],
  ["audio/m4a", "m4a"],
  ["audio/mp3", "mp3"],
  ["audio/mp4", "m4a"],
  ["audio/mpeg", "mp3"],
  ["audio/ogg", "ogg"],
  ["audio/opus", "opus"],
  ["audio/wav", "wav"],
  ["audio/x-m4a", "m4a"],
  ["audio/x-wav", "wav"],
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
  ["video/webm", "webm"],
  ["video/x-m4v", "m4v"],
]);
const BY_ENDING = new Map([
  ["aac", "audio/aac"],
  ["flac", "audio/flac"],
  ["m4a", "audio/mp4"],
  ["m4v", "video/mp4"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["mp4", "video/mp4"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["wav", "audio/wav"],
  ["webm", "video/webm"],
]);

/** What says nothing of a file: a host that serves any of them the same way. */
const NAMELESS = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);

/**
 * What a recording is, by its host's word, else by its address's ending. A list of parts
 * (mpegurl) and a web page are none.
 */
export const kindOf = (contentType: string, address: string) => {
  const said = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  const ending = nodePath.extname(new URL(address).pathname).slice(1);
  const type = NAMELESS.has(said) ? BY_ENDING.get(ending.toLowerCase()) : said;
  if (
    type === undefined ||
    type.includes("mpegurl") ||
    !/^(?:audio|video)\/[\w.+-]+$|^application\/ogg$/u.test(type)
  ) {
    return;
  }
  return { ending: ENDINGS.get(type) ?? "bin", type };
};
