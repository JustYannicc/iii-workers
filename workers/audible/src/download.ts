// A playable copy of one book: ask Audible for a download licence as the account, fetch the file
// its licence points at, open the voucher with the account's device facts, decrypt the audio in
// place (src/aaxc.ts) and put the book, its cover and its description into storage.
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { checkAddress } from "address-guard";
import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { decryptInPlace, NotAaxcError } from "./aaxc.ts";
import { RawProduct, toBook } from "./answers.ts";
import { DownloadFailed } from "./contracts.ts";
import type { Copy } from "./contracts.ts";
import { deviceOf } from "./device.ts";
import { keysOf, recordCopy, StorageTroubleError, upload } from "./files.ts";
import type { Place } from "./files.ts";
import { LIBRARY_GROUPS } from "./library.ts";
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

const failed = (
  asin: string,
  reason: DownloadFailed["reason"],
  message: string
) => new DownloadFailed({ asin, message, reason });

/**
 * A test or a proof against a stand-in on this machine sets AUDIBLE_ALLOW_PRIVATE_CONTENT=1; it
 * is the host's to set, not a caller's. Everywhere else a licence pointing at this host or a
 * private network is refused.
 */
const allowPrivate = () => process.env.AUDIBLE_ALLOW_PRIVATE_CONTENT === "1";

/** A URL from an answer, or a failure saying what was wrong with it. */
const parsed = (asin: string, text: string, base?: URL) =>
  Effect.try({
    catch: () =>
      failed(asin, "failed", `${JSON.stringify(text)} is not an address`),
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

/**
 * Fetch a file to disk, following redirects only to public HTTPS addresses, and refusing one
 * larger than `most` bytes, announced or not. `what` names it in failures.
 */
const fetchTo = (
  asin: string,
  start: string,
  path: string,
  most: number,
  what = "the book"
) =>
  Effect.gen(function* fetching() {
    let url = yield* parsed(asin, start);
    for (let hop = 0; hop < 6; hop += 1) {
      if (
        url.protocol !== "https:" &&
        !(allowPrivate() && url.protocol === "http:")
      ) {
        return yield* failed(
          asin,
          "failed",
          `${what} is at ${url.protocol} and only HTTPS is fetched`
        );
      }
      yield* checkAddress(url, allowPrivate()).pipe(
        Effect.mapError((refused) => failed(asin, "failed", refused.message))
      );
      const target = url;
      const response = yield* Effect.tryPromise({
        catch: (error) =>
          failed(asin, "failed", `${what} did not answer: ${String(error)}`),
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
        return yield* failed(
          asin,
          "failed",
          `${what} answered HTTP ${response.status}`
        );
      }
      const length = Number(response.headers.get("content-length") ?? "0");
      if (length > most) {
        return yield* failed(
          asin,
          "too_large",
          `${what} is ${Math.round(length / 1e6)} MB, more than the ${Math.round(most / 1e6)} MB allowed (maxDownloadMb for a book)`
        );
      }
      const type = response.headers.get("content-type") ?? "";
      const { body } = response;
      // Counted inside the pipeline, so no chunk can pass before the file takes it.
      const count = counter(most);
      yield* Effect.tryPromise({
        catch: (error) =>
          count.state.seen > most
            ? failed(
                asin,
                "too_large",
                `${what} is larger than the ${Math.round(most / 1e6)} MB allowed (maxDownloadMb for a book)`
              )
            : failed(asin, "failed", `${what} broke off: ${String(error)}`),
        try: async () => {
          await pipeline(
            Readable.fromWeb(body),
            count.stream,
            createWriteStream(path)
          );
        },
      });
      return { bytes: count.state.seen, type };
    }
    return yield* failed(
      asin,
      "failed",
      `${what} redirected more than five times`
    );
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
                await writeFile(path, Buffer.from(answer.body ?? "", "base64"));
                return true;
              })
            : Effect.succeed(false)
        ),
        Effect.orElseSucceed(() => false)
      );

type LicenceAnswer = (typeof Licence.Type)["content_license"];

/** What a licence lets this worker fetch: its DRM and the file's address, or why not. */
const usableLicence = (asin: string, title: string, licence: LicenceAnswer) =>
  Effect.gen(function* usable() {
    if (licence.status_code !== "Granted") {
      const why = (licence.license_denial_reasons ?? [])
        .map((reason) => reason.message ?? reason.rejectionReason)
        .filter(Boolean)
        .join("; ");
      return yield* failed(
        asin,
        "not_licensed",
        `Audible did not grant a download of ${title}${why ? `: ${why}` : ""}`
      );
    }
    const drm = licence.drm_type ?? "";
    if (drm !== "Adrm" && drm !== "Mpeg") {
      return yield* failed(
        asin,
        "not_licensed",
        `Audible offers ${title} only as ${drm || "an unknown format"}, which this worker cannot open (Widevine-only titles need an Android registration)`
      );
    }
    const offline = licence.content_metadata?.content_url?.offline_url;
    if (offline === undefined || offline === null || offline === "") {
      return yield* failed(
        asin,
        "not_licensed",
        "the licence carries no download address"
      );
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
      return yield* failed(
        asin,
        "not_licensed",
        "the licence carries no voucher"
      );
    }
    const device = yield* deviceOf(asin, account);
    return yield* Effect.try({
      catch: (error) =>
        failed(
          asin,
          "unreadable",
          error instanceof BadVoucherError ? error.message : String(error)
        ),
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
            Effect.fail<DownloadFailed | typeof refused>(
              refused.status === 404
                ? failed(
                    asin,
                    "not_owned",
                    `${asin} is not in this account's library in ${marketplace}`
                  )
                : refused
            )
          )
        );
      const book = toBook(item.item);
      const licence = yield* service
        .send({
          account,
          body: LICENCE_BODY,
          method: "POST",
          path: `/1.0/content/${encodeURIComponent(asin)}/licenserequest`,
          ...at(marketplace),
        })
        .pipe(
          service.as(Licence),
          Effect.map(({ content_license }) => content_license)
        );
      const { drm, offline } = yield* usableLicence(asin, book.title, licence);
      const opened =
        drm === "Adrm"
          ? yield* openLicence(asin, account, licence.license_response)
          : undefined;

      const folder = yield* Effect.acquireRelease(
        Effect.promise(
          async () => await mkdtemp(nodePath.join(tmpdir(), "audible-"))
        ),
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
        yield* Effect.tryPromise({
          catch: (error) =>
            failed(
              asin,
              "unreadable",
              error instanceof NotAaxcError
                ? `not an AAXC file: ${error.message}`
                : String(error)
            ),
          try: async () =>
            await decryptInPlace(audioPath, opened.key, opened.iv),
        });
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
      ).pipe(
        Effect.mapError((error) =>
          failed(
            asin,
            error instanceof StorageTroubleError || error._tag === "CallFailed"
              ? "unavailable"
              : "failed",
            error.message
          )
        )
      );
      if (hasCover) {
        yield* upload(bucket, keys.cover, coverPath, "image/jpeg").pipe(
          Effect.mapError((error) => failed(asin, "unavailable", error.message))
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
        Effect.mapError((error) =>
          failed(
            asin,
            "unavailable",
            `storage did not take the copy's description: ${error.message}`
          )
        )
      );
      yield* note({ bytes, chapters: chapters.length, drm });
      return copy;
    })
  );
