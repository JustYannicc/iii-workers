// What a file inside a Takeout archive is, from its path alone: Takeout keeps a person's photos
// under Takeout/Google Photos/<folder>/, a folder per album and one per year, each photo or video
// beside a JSON file of its metadata (https://support.google.com/accounts/answer/3024190).

const PHOTO = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "heic",
  "heif",
  "tif",
  "tiff",
  "bmp",
  "dng",
  "raw",
  "cr2",
  "nef",
  "arw",
]);
const VIDEO = new Set([
  "mp4",
  "m4v",
  "mov",
  "3gp",
  "avi",
  "mkv",
  "webm",
  "mts",
  "m2ts",
  "wmv",
  "mpg",
  "mpeg",
]);
const TYPES = new Map<string, string>([
  ["3gp", "video/3gpp"],
  ["avi", "video/x-msvideo"],
  ["gif", "image/gif"],
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["json", "application/json"],
  ["m4v", "video/x-m4v"],
  ["mkv", "video/x-matroska"],
  ["mov", "video/quicktime"],
  ["mp4", "video/mp4"],
  ["png", "image/png"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["webm", "video/webm"],
  ["webp", "image/webp"],
]);

const extensionOf = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
};

/** PHOTO, VIDEO, METADATA (the JSON beside a file, or an album's), or OTHER. */
export const typeOf = (path: string) => {
  const extension = extensionOf(path);
  if (PHOTO.has(extension)) {
    return "PHOTO" as const;
  }
  if (VIDEO.has(extension)) {
    return "VIDEO" as const;
  }
  return extension === "json" ? ("METADATA" as const) : ("OTHER" as const);
};

/**
 * The folder a file is in under the archive's Google Photos folder (Takeout/<Google Photos>/
 * <folder>/<file>): an album's name, or a year folder. Takeout names both folders in the account's
 * language, so the place in the path is what counts, never the words.
 */
export const folderOf = (path: string) => {
  const segments = path.split("/");
  return segments.length >= 4 ? (segments[2] ?? null) : null;
};

/**
 * Whether a path can name an object in storage as it is: no folder segment that is empty, `.` or
 * `..`, and no leading slash or backslash, so the copy stays under its archive's prefix.
 */
export const storableAs = (path: string) =>
  !path.includes("\\") &&
  path
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** The type the stored copy is given. */
export const contentTypeOf = (path: string) =>
  TYPES.get(extensionOf(path)) ?? "application/octet-stream";
