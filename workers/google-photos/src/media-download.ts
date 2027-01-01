// Resolve the item afresh on the service that owns it. Google's base URL is short-lived and
// stays inside this invocation. Only the opaque path parameter reaches Connect.
import { randomUUID } from "node:crypto";

import { UnexpectedAnswer } from "connect/service";
import { Effect, Predicate } from "effect";
import { implement } from "iii-effect";

import { readLibraryItem } from "./library-items.ts";
import { itemOf } from "./library-shapes.ts";
import { downloadMedia, MediaUnavailable } from "./media-contract.ts";
import { note } from "./note.ts";
import { pickedPage } from "./picker.ts";
import { library, MEDIA_ORIGIN, service } from "./service.ts";
import { settings } from "./settings.ts";
import { upload, uploadAddress } from "./storage.ts";

type Input = typeof downloadMedia.input.Type;

const unexpected = (reason: string) =>
  new UnexpectedAnswer({ service: "Google Photos", reason });

const pickedItem = Effect.fnUntraced(function* pickedItem(
  account: string,
  session: string,
  id: string
) {
  const seen = new Set<string>();
  let token: string | undefined;
  // Picker sessions hold at most 2,000 selections, even if each page carries only one.
  while (seen.size < 2000) {
    const query = { account, limit: 100, session_id: session };
    const page = yield* pickedPage(
      token === undefined ? query : { ...query, page_token: token }
    );
    const found = page.mediaItems?.find((item) => item.id === id);
    if (found !== undefined) {
      return {
        baseUrl: found.mediaFile?.baseUrl,
        mime: found.mediaFile?.mimeType,
        status:
          found.mediaFile?.mediaFileMetadata?.videoMetadata?.processingStatus,
        type: found.type,
      };
    }
    token = page.nextPageToken;
    if (token === undefined || token === "") {
      return yield* new MediaUnavailable({ why: "not_picked" });
    }
    if (seen.has(token)) {
      break;
    }
    seen.add(token);
  }
  return yield* unexpected("the selection did not finish paging");
});

const libraryItem = Effect.fnUntraced(function* libraryItem(
  account: string,
  id: string
) {
  const item = yield* readLibraryItem(account, id);
  if (item.id !== id) {
    return yield* unexpected("the Library returned a different item");
  }
  const video = item.mediaMetadata?.video;
  return {
    status: Predicate.hasProperty(video, "status") ? video.status : undefined,
    baseUrl: item.baseUrl,
    type: itemOf(item).type,
    mime: item.mimeType,
  };
});

// https://developers.google.com/photos/overview/access-media-items
const parameters = ({ type, width, height }: Input) => {
  if (type === "VIDEO") {
    return "dv";
  }
  const size: string[] = [];
  if (width !== undefined) {
    size.push(`w${width}`);
  }
  if (height !== undefined) {
    size.push(`h${height}`);
  }
  return size.length === 0 ? "d" : size.join("-");
};

// Match the address as supplied. A URL parser could normalize a different path to this prefix.
const mediaPath = (base: string, picked: boolean) => {
  const prefix = picked ? `${MEDIA_ORIGIN}/ppa/` : `${MEDIA_ORIGIN}/lr/`;
  const item = base.slice(prefix.length);
  return base.startsWith(prefix) &&
    /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u.test(item)
    ? item
    : undefined;
};

const contentType = (value: string | null | undefined) => {
  const type = value?.split(";")[0]?.trim().toLowerCase();
  return type !== undefined && /^(?:image|video)\/[a-z0-9.+-]+$/u.test(type)
    ? type
    : undefined;
};

const mediaBytes = Effect.fnUntraced(function* mediaBytes(
  file: { readonly base64: string; readonly content_type: string | null },
  mime: string | undefined,
  expected: string
) {
  const type =
    file.content_type === null ||
    file.content_type === "application/octet-stream"
      ? mime
      : contentType(file.content_type);
  if (type === undefined || !type.startsWith(expected)) {
    return yield* unexpected("unexpected media content type");
  }
  const body = Buffer.from(file.base64, "base64");
  if (body.length === 0 || body.toString("base64") !== file.base64) {
    return yield* unexpected("missing or malformed media bytes");
  }
  return { body, type };
});

/** One item's bytes as Google answers them for `input`, and their type. Nothing is stored. */
export const mediaFile = Effect.fnUntraced(function* mediaFile(input: Input) {
  const picked = input.source === "picked";
  const api = picked ? service : library;
  // Resolve the default once, including for a selection that spans several pages.
  const account = input.account ?? (yield* api.find()).account;
  yield* note({ source: input.source, type: input.type });
  const item =
    input.session_id === undefined
      ? yield* libraryItem(account, input.id)
      : yield* pickedItem(account, input.session_id, input.id);
  const expected = input.type === "VIDEO" ? "video/" : "image/";
  const mime = contentType(item.mime);
  if (
    (item.type !== "UNKNOWN" && item.type !== input.type) ||
    (mime !== undefined && !mime.startsWith(expected))
  ) {
    return yield* new MediaUnavailable({ why: "wrong_type" });
  }
  if (
    (item.baseUrl === undefined ||
      item.baseUrl === "" ||
      (item.status !== undefined && item.status !== "READY")) &&
    input.type === "VIDEO"
  ) {
    return yield* new MediaUnavailable({ why: "not_ready" });
  }
  const part = mediaPath(item.baseUrl ?? "", picked);
  if (part === undefined) {
    return yield* unexpected("missing or unsupported media address");
  }
  const file = yield* api.download({
    account,
    media: { origin: MEDIA_ORIGIN },
    method: "GET",
    path: picked ? "/ppa/{+item}" : "/lr/{+item}",
    params: { item: `${part}=${parameters(input)}` },
  });
  yield* note({ file_changed: file.blanked === true });
  if (file.blanked === true) {
    return yield* unexpected(
      "the item did not come byte for byte as Google has it, so nothing was stored: a person can download it in Google Photos"
    );
  }
  return yield* mediaBytes(file, mime, expected);
});

export const downloadMediaLive = implement(downloadMedia, (input) =>
  Effect.gen(function* download() {
    const { body, type } = yield* mediaFile(input);
    const { exportBucket: bucket } = yield* settings.get;
    const key = `media/${randomUUID()}`;
    const target = { bucket, key, contentType: type };
    const { url } = yield* uploadAddress(target);
    yield* upload(url, target, body.length, body);
    yield* note({ copied_bytes: body.length });
    return { bucket, key, bytes: body.length, content_type: type };
  })
);
