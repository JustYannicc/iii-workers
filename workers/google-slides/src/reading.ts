// The handlers that read: one request each through connect, decoded with the parts of Google's
// answer this worker reads, and described as the contract says.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { fetchPresentation, pagePath } from "./api.ts";
import {
  getPage,
  getPresentation,
  getThumbnail,
  readPresentation,
} from "./contracts.ts";
import {
  cellsOf,
  editLink,
  flatten,
  notesOf,
  pageOf,
  pagePoints,
  textOf,
} from "./describe.ts";
import { Page, Thumbnail } from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { imageAt } from "./thumbnail.ts";

export const getPresentationLive = implement(
  getPresentation,
  ({ account, presentation_id }) =>
    Effect.gen(function* getPresentationHandler() {
      const log = yield* EvlogLogger;
      const { elementTextLimit, slideLimit } = yield* settings.get;
      // Not the masters, nor the layouts' own elements: they are most of a themed deck.
      const deck = yield* fetchPresentation(
        account,
        presentation_id,
        "title,locale,revisionId,pageSize,layouts(objectId,layoutProperties),slides"
      );
      const slides = deck.slides ?? [];
      log.set({
        "google-slides": {
          presentation: deck.presentationId,
          slides: slides.length,
        },
      });
      return {
        edit_link: editLink(deck.presentationId),
        height_pt: pagePoints(deck.pageSize?.height),
        layouts: (deck.layouts ?? []).map((layout) => ({
          display_name: layout.layoutProperties?.displayName ?? null,
          name: layout.layoutProperties?.name ?? null,
          object_id: layout.objectId,
        })),
        locale: deck.locale ?? null,
        presentation_id: deck.presentationId,
        revision_id: deck.revisionId ?? null,
        slide_count: slides.length,
        slides: slides
          .slice(0, slideLimit)
          .map((slide) => pageOf(slide, elementTextLimit)),
        slides_truncated: slides.length > slideLimit,
        title: deck.title ?? "",
        width_pt: pagePoints(deck.pageSize?.width),
      };
    })
);

export const readPresentationLive = implement(
  readPresentation,
  ({ account, presentation_id }) =>
    Effect.gen(function* readPresentationHandler() {
      const log = yield* EvlogLogger;
      const { textLimit } = yield* settings.get;
      const deck = yield* fetchPresentation(
        account,
        presentation_id,
        "title,slides(objectId,pageElements,slideProperties)"
      );
      // What is left of textLimit; once it is spent, texts are cut and then left out.
      let left = textLimit;
      let truncated = false;
      const take = (text: string) => {
        const kept = text.slice(0, left);
        truncated ||= kept.length < text.length;
        left -= kept.length;
        return kept;
      };
      const slides = (deck.slides ?? []).map((slide) => {
        const texts = flatten(slide.pageElements ?? []).flatMap((element) =>
          (element.table === undefined
            ? [{ column: null, row: null, text: textOf(element.shape?.text) }]
            : cellsOf(element)
          )
            .map((piece) => ({
              ...piece,
              object_id: element.objectId,
              text: take(piece.text),
            }))
            .filter((piece) => piece.text !== "")
        );
        const notes = notesOf(slide);
        const kept = take(notes?.text ?? "");
        return {
          notes: kept === "" ? null : kept,
          notes_object_id: notes?.id ?? null,
          object_id: slide.objectId,
          texts,
        };
      });
      log.set({
        "google-slides": {
          presentation: deck.presentationId,
          slides: slides.length,
          truncated,
        },
      });
      return {
        presentation_id: deck.presentationId,
        slides,
        title: deck.title ?? "",
        truncated,
      };
    })
);

export const getPageLive = implement(
  getPage,
  ({ account, page_id, presentation_id }) =>
    Effect.gen(function* getPageHandler() {
      const log = yield* EvlogLogger;
      const { elementTextLimit } = yield* settings.get;
      const page = yield* service
        .send({
          account,
          method: "GET",
          ...pagePath(presentation_id, page_id),
        })
        .pipe(service.as(Page));
      const described = pageOf(page, elementTextLimit);
      log.set({
        "google-slides": {
          elements: described.elements.length,
          page: page.objectId,
          presentation: presentation_id,
        },
      });
      return described;
    })
);

const SIZES = { large: "LARGE", medium: "MEDIUM", small: "SMALL" } as const;

export const getThumbnailLive = implement(
  getThumbnail,
  ({ account, page_id, presentation_id, size }) =>
    Effect.gen(function* getThumbnailHandler() {
      const log = yield* EvlogLogger;
      log.set({
        "google-slides": { page: page_id, presentation: presentation_id },
      });
      const thumbnail = yield* service
        .send({
          account,
          method: "GET",
          params: pagePath(presentation_id, page_id).params,
          path: `${pagePath(presentation_id, page_id).path}/thumbnail`,
          query: {
            "thumbnailProperties.mimeType": "PNG",
            "thumbnailProperties.thumbnailSize":
              size === undefined ? undefined : SIZES[size],
          },
        })
        .pipe(service.as(Thumbnail));
      const base64 = yield* imageAt(thumbnail.contentUrl);
      log.set({ "google-slides": { thumbnail_bytes: base64.length } });
      return {
        base64,
        height: thumbnail.height,
        mime_type: "image/png" as const,
        width: thumbnail.width,
      };
    })
);
