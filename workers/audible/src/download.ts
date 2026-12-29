// A playable copy of one book: ask Audible for a download licence as the account, fetch the file
// its licence points at, open the voucher with the account's device facts, decrypt the audio in
// place (src/aaxc.ts) and put the book, its cover and its description into storage.
import { rm } from "node:fs/promises";
import nodePath from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { checkAddress } from "address-guard";
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { decryptInPlace, NotAaxcError } from "./aaxc.ts";
import { RawProduct, toBook } from "./answers.ts";
import type { Copy } from "./contracts.ts";
import { denialsOf, drmNoted, failed } from "./copy-failures.ts";
import { deviceOf } from "./device.ts";
import { keysOf, recordCopy, upload } from "./files.ts";
import type { Place } from "./files.ts";
import { LIBRARY_GROUPS } from "./library.ts";
import {
  privateFolder,
  privateWriteStream,
  writePrivateFile,
} from "./private-files.ts";
import { at, note, service } from "./service.ts";
import { settings } from "./settings.ts";
import { BadVoucherError, openVoucher } from "./voucher.ts";

export type Stage = "licence" | "download" | "decrypt" | "store";

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const RawChapter = Schema.Struct({
  length_ms: Schema.Finite,
  start_offset_ms: Schema.Finite,
  title: Schema.String,
});

const Licence = Schema.Struct({
  content_license: Schema.Struct({
    content_metadata: maybe(
      Schema.Struct({
        chapter_info: maybe(
          Schema.Struct({
            chapters: maybe(Schema.Array(RawChapter)),
            runtime_length_ms: maybe(Schema.Finite),
          })
        ),
        content_url: maybe(
          Schema.Struct({ offline_url: maybe(Schema.String) })
        ),
      })
    ),
    drm_type: maybe(Schema.String),
    license_denial_reasons: maybe(
      Schema.Array(
        Schema.Struct({
          message: maybe(Schema.String),
          rejectionReason: maybe(Schema.String),
        })
      )
    ),
    license_response: maybe(Schema.String),
    status_code: maybe(Schema.String),
  }),
});

/** What Audible's apps ask for: a download, AAXC or plain, chapters by title in order. */
const LICENCE_BODY = {
  chapter_titles_type: "Flat",
  consumption_type: "Download",
  quality: "High",
  response_groups: "last_position_heard,pdf_url,content_reference,chapter_info",
  spatial: false,
  supported_media_features: {
    chapter_titles_type: "Flat",
    codecs: ["mp4a.40.2", "mp4a.40.42"],
    drm_types: ["Mpeg", "Adrm"],
  },
  tenant_id: "Audible",
};

/**
 * A test or a proof against a stand-in on this machine sets AUDIBLE_ALLOW_PRIVATE_CONTENT=1; it
 * is the host's to set, not a caller's. Everywhere else a licence pointing at this host or a
 * private network is refused.
 */
const allowPrivate = () => process.env.AUDIBLE_ALLOW_PRIVATE_CONTENT === "1";

/** A URL from an answer, or a failure that names nothing of it. */
const parsed = (asin: string, text: string, base?: URL) =>
  Effect.try({
    catch: () => failed(asin, "addressUnreadable"),
    try: () => new URL(text, base),
  });

/** Counts what passes and stops the stream once it is more than `most` bytes. */
const counter = (most: number) => {
  const state = { seen: 0 };
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      state.seen += chunk.length;
      if (state.seen > most) {
        done(new Error("larger than the limit"));
        return;
      }
      done(null, chunk);
    },
  });
  return { state, stream };
};

/** The limit as a person sets it, for the wide event. */
const megabytes = (bytes: number) => Math.round(bytes / 1e6);

/**
 * Fetch a file to disk, following redirects only to public HTTPS addresses, and refusing one
 * larger than `most` bytes, announced or not. Its failures name no address and no server's words.
 */
const fetchTo = (asin: string, start: string, path: string, most: number) =>
  Effect.gen(function* fetching() {
    let url = yield* parsed(asin, start);
    for (let hop = 0; hop < 6; hop += 1) {
      if (
        url.protocol !== "https:" &&
        !(allowPrivate() && url.protocol === "http:")
      ) {
        return yield* failed(asin, "notHttps");
      }
      yield* checkAddress(url, allowPrivate()).pipe(
        Effect.mapError(() => failed(asin, "notPublic"))
      );
      const target = url;
      const response = yield* Effect.tryPromise({
        catch: () => failed(asin, "noAnswer"),
        try: async () => await fetch(target, { redirect: "manual" }),
      });
      const next = response.headers.get("location");
      if (
        response.status >= 300 &&
        response.status < 400 &&
        next !== null &&
        next !== ""
      ) {
        url = yield* parsed(asin, next, url);
        continue;
      }
      if (!response.ok || response.body === null) {
        yield* note({ download_status: response.status });
        return yield* failed(asin, "refused");
      }
      const length = Number(response.headers.get("content-length") ?? "0");
      if (length > most) {
        yield* note({
          announced_mb: megabytes(length),
          most_mb: megabytes(most),
        });
        return yield* failed(asin, "tooLarge");
      }
      const type = response.headers.get("content-type") ?? "";
      const { body } = response;
      // Counted inside the pipeline, so no chunk can pass before the file takes it.
      const count = counter(most);
      yield* Effect.tryPromise({
        catch: () =>
          failed(asin, count.state.seen > most ? "tooLarge" : "brokeOff"),
        try: async () => {
          await pipeline(
            Readable.fromWeb(body),
            count.stream,
            await privateWriteStream(path)
          );
        },
      });
      return { bytes: count.state.seen, type };
    }
    return yield* failed(asin, "redirects");
  });

/**
 * iii's web worker, for the cover: small enough for its answer (it caps a body at 5 MiB). The
 * book itself is hundreds of megabytes, past that cap, so it streams to disk in fetchTo.
 */
export const webFetch = defineFunction({
  description:
    "One outbound HTTP request through the address guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    max_bytes: Schema.Int,
    response_format: Schema.Literal("base64"),
    url: Schema.String,
  }),
  output: Schema.Struct({
    body: Schema.optionalKey(Schema.String),
    bytes_truncated: Schema.optionalKey(Schema.Boolean),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.Int),
  }),
});

/** The largest cover kept. Audible's 500-pixel covers are tens of kilobytes. */
const MOST_COVER_BYTES = 5 * 1024 * 1024;

/** The cover at the size the feed uses, when the catalogue has one; a missing cover is no failure. */
const fetchCover = (url: string | undefined, path: string) =>
  url === undefined || url === ""
    ? Effect.succeed(false)
    : call(webFetch, {
        max_bytes: MOST_COVER_BYTES,
        response_format: "base64",
        url,
      }).pipe(
        Effect.flatMap((answer) =>
          answer.ok &&
          answer.status === 200 &&
          answer.bytes_truncated !== true &&
          answer.body !== undefined
            ? Effect.tryPromise(async () => {
                await writePrivateFile(
                  path,
                  Buffer.from(answer.body ?? "", "base64")
                );
                return true;
              })
            : Effect.succeed(false)
        ),
        Effect.orElseSucceed(() => false)
      );

type LicenceAnswer = (typeof Licence.Type)["content_license"];

/**
 * What a licence lets this worker fetch: its DRM and the file's address, or why not. A refusal
 * keeps only Audible's reason codes known here (`denied`), never its message.
 */
const usableLicence = (asin: string, licence: LicenceAnswer) =>
  Effect.gen(function* usable() {
    if (licence.status_code !== "Granted") {
      const denied = denialsOf(licence.license_denial_reasons ?? []);
      yield* note({ denied: denied.join(",") });
      return yield* failed(asin, "denied", denied);
    }
    const drm = licence.drm_type ?? "";
    if (drm !== "Adrm" && drm !== "Mpeg") {
      yield* note({ drm: drmNoted(drm) });
      return yield* failed(asin, "unopenableFormat");
    }
    const offline = licence.content_metadata?.content_url?.offline_url;
    if (offline === undefined || offline === null || offline === "") {
      return yield* failed(asin, "noAddress");
    }
    return { drm, offline };
  });

/** The book's key and IV, from the voucher an AAXC licence carries. */
const openLicence = (
  asin: string,
  account: string | undefined,
  voucher: string | null | undefined
) =>
  Effect.gen(function* open() {
    if (voucher === undefined || voucher === null || voucher === "") {
      return yield* failed(asin, "noVoucher");
    }
    const device = yield* deviceOf(asin, account);
    return yield* Effect.try({
      catch: (error) =>
        error instanceof BadVoucherError && error.code === "wrong_device"
          ? failed(asin, "wrongDevice")
          : failed(asin, "voucherUnreadable"),
      try: () => openVoucher(device, asin, voucher),
    });
  });

/** The chapters as the licence lists them, and the book's runtime. */
const chaptersOf = (licence: LicenceAnswer) => {
  const chapters = (licence.content_metadata?.chapter_info?.chapters ?? []).map(
    (chapter) => ({
      length_ms: Math.round(chapter.length_ms),
      start_ms: Math.round(chapter.start_offset_ms),
      title: chapter.title,
    })
  );
  const runtime =
    licence.content_metadata?.chapter_info?.runtime_length_ms ??
    chapters.reduce((sum, chapter) => sum + chapter.length_ms, 0);
  return { chapters, runtime_ms: Math.round(runtime) };
};

/**
 * Make a copy of one book in storage, as the account the place names and under its key; `onStage`
 * hears each stage as it starts.
 */
export const copyBook = (
  place: Place,
  onStage: (stage: Stage) => Effect.Effect<void>
) =>
  Effect.scoped(
    Effect.gen(function* copying() {
      const { account, asin, marketplace } = place;
      const { bucket, maxDownloadMb, prefix } = yield* settings.get;
      const keys = keysOf(prefix, place);

      yield* onStage("licence");
      const item = yield* service
        .send({
          account,
          method: "GET",
          path: `/1.0/library/${encodeURIComponent(asin)}`,
          query: { image_sizes: "500", response_groups: LIBRARY_GROUPS },
          ...at(marketplace),
        })
        .pipe(
          service.as(Schema.Struct({ item: RawProduct })),
          Effect.catchTag("ServiceRefused", (refused) =>
            Effect.fail(
              refused.status === 404 ? failed(asin, "notOwned") : refused
            )
          )
        );
      const book = toBook(item.item);
      const licence = yield* service
        .send({
          account,
          body: LICENCE_BODY,
          method: "POST",
          params: { asin },
          path: "/1.0/content/{asin}/licenserequest",
          // Asks for the key to a book the account has: its library and credits stay as they are, so
          // without an answer there is no change to look for, and asking again gets another licence.
          reads: true,
          ...at(marketplace),
        })
        .pipe(
          service.as(Licence),
          Effect.map(({ content_license }) => content_license)
        );
      const { drm, offline } = yield* usableLicence(asin, licence);
      const opened =
        drm === "Adrm"
          ? yield* openLicence(asin, account, licence.license_response)
          : undefined;

      const folder = yield* Effect.acquireRelease(
        Effect.promise(async () => await privateFolder("audible-")),
        (path) =>
          Effect.promise(async () => {
            await rm(path, { force: true, recursive: true });
          })
      );
      const audioPath = nodePath.join(folder, "book");
      yield* onStage("download");
      const fetched = yield* fetchTo(
        asin,
        offline,
        audioPath,
        maxDownloadMb * 1024 * 1024
      );

      const plainMpeg = drm === "Mpeg";
      if (opened) {
        yield* onStage("decrypt");
        // Where decryption stopped goes on the wide event, as a code: never the file's bytes.
        yield* Effect.tryPromise({
          catch: (error) =>
            error instanceof NotAaxcError ? error.code : "other",
          try: async () =>
            await decryptInPlace(audioPath, opened.key, opened.iv),
        }).pipe(
          Effect.catch((error) =>
            note({ aaxc: error }).pipe(
              Effect.andThen(Effect.fail(failed(asin, "notAaxc")))
            )
          )
        );
      }

      yield* onStage("store");
      const mp3 = plainMpeg && /mpeg|mp3/iu.test(fetched.type);
      const key = mp3 ? keys.mp3 : keys.m4b;
      const contentType = mp3 ? "audio/mpeg" : "audio/mp4";
      const coverPath = nodePath.join(folder, "cover.jpg");
      const [bytes, hasCover] = yield* Effect.all(
        [
          upload(bucket, key, audioPath, contentType),
          fetchCover(book.cover_url, coverPath),
        ],
        { concurrency: 2 }
      ).pipe(Effect.mapError(() => failed(asin, "notStored")));
      if (hasCover) {
        yield* upload(bucket, keys.cover, coverPath, "image/jpeg").pipe(
          Effect.mapError(() => failed(asin, "coverNotStored"))
        );
      }
      const { chapters, runtime_ms } = chaptersOf(licence);
      const copy: Copy = {
        asin,
        authors: book.authors,
        bytes,
        chapters,
        content_type: contentType,
        file: { bucket, key },
        narrators: book.narrators,
        runtime_ms,
        title: book.title,
        ...(hasCover ? { cover: { bucket, key: keys.cover } } : {}),
        ...(book.summary !== undefined && book.summary !== ""
          ? { summary: book.summary }
          : {}),
      };
      yield* recordCopy(bucket, prefix, place, copy).pipe(
        Effect.mapError(() => failed(asin, "descriptionNotStored"))
      );
      yield* note({ bytes, chapters: chapters.length, drm });
      return copy;
    })
  );
