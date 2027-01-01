// The handlers that read: one request each through connect, decoded with the parts of Google's
// answer this worker reads, and described as the contract says.
import { byRoute, onItsWay } from "connect/tools";
import { Effect } from "effect";
import { bytesOf, fitting, MOST_BYTES } from "google-suite/answer-size";
import { EvlogLogger, implement } from "iii-effect";

import { fetchPresentation, pagePath } from "./api.ts";
import {
  getPage,
  getPresentation,
  getThumbnail,
  readPresentation,
  UnexpectedAnswer,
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
import { roomForSlides, slidesFrom } from "./parts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { imageAt } from "./thumbnail.ts";
import { pageByTools, presentationByTools } from "./tools.ts";

// A change that reads the deck before acting still uses fetchPresentation directly.
const presentationForRead = (
  account: string | undefined,
  id: string,
  view: "describe" | "read"
) =>
  byRoute({
    api: () =>
      fetchPresentation(
        account,
        id,
        view === "describe"
          ? "title,locale,revisionId,pageSize,layouts(objectId,layoutProperties),slides"
          : "title,slides(objectId,pageElements,slideProperties)"
      ),
    tools: () => presentationByTools(account, id, view),
  }).pipe(onItsWay(service, account));

// There is no cursor within one slide or the layouts. Dropping elements would hide them.
const tooLarge = () =>
  new UnexpectedAnswer({
    reason:
      "The presentation details or a single slide without its text exceed the size of one answer.",
    service: "Google Slides",
  });

/** A page described in `bytes`, its texts cut shorter until it fits; without any where it never does. */
const describedIn = (page: Page, textLimit: number, bytes: number) => {
  let limit = textLimit;
  let described = pageOf(page, limit);
  while (limit > 0 && bytesOf(JSON.stringify(described)) > bytes) {
    limit = Math.floor(limit / 2);
    described = pageOf(page, limit);
  }
  return described;
};

export const getPresentationLive = implement(
  getPresentation,
  ({ account, from_slide: from = 1, presentation_id }) =>
    Effect.gen(function* getPresentationHandler() {
      const log = yield* EvlogLogger;
      const { elementTextLimit, slideLimit } = yield* settings.get;
      const deck = yield* presentationForRead(
        account,
        presentation_id,
        "describe"
      );
      const slides = deck.slides ?? [];
      const layouts = (deck.layouts ?? []).map((layout) => ({
        display_name: layout.layoutProperties?.displayName ?? null,
        name: layout.layoutProperties?.name ?? null,
        object_id: layout.objectId,
      }));
      const details = {
        edit_link: editLink(deck.presentationId),
        height_pt: pagePoints(deck.pageSize?.height),
        layouts,
        locale: deck.locale ?? null,
        presentation_id: deck.presentationId,
        revision_id: deck.revisionId ?? null,
        slide_count: slides.length,
        title: deck.title ?? "",
        width_pt: pagePoints(deck.pageSize?.width),
      };
      const room = roomForSlides(details, "slides_truncated");
      let used = 0;
      const part = slidesFrom(slides, from, slideLimit, (slide, isFirst) => {
        const page = describedIn(
          slide,
          elementTextLimit,
          isFirst ? room : Number.POSITIVE_INFINITY
        );
        const size = bytesOf(JSON.stringify(page)) + (isFirst ? 0 : 1);
        if (!isFirst && used + size > room) {
          return;
        }
        used += size;
        return page;
      });
      if (used > room) {
        return yield* tooLarge();
      }
      log.set({
        "google-slides": {
          presentation: deck.presentationId,
          slides: slides.length,
        },
      });
      return {
        ...details,
        next_slide: part.next,
        slides: part.taken,
        slides_truncated: part.next !== null,
      };
    })
);

/** The texts of a slide, each with the object it is in, table cells and speaker notes included. */
const textsOf = (slide: Page) => {
  const notes = notesOf(slide);
  return {
    notes: notes?.text === undefined || notes.text === "" ? null : notes.text,
    notes_object_id: notes?.id ?? null,
    object_id: slide.objectId,
    texts: flatten(slide.pageElements ?? [])
      .flatMap((element) =>
        (element.table === undefined
          ? [{ column: null, row: null, text: textOf(element.shape?.text) }]
          : cellsOf(element)
        ).map((piece) => ({ ...piece, object_id: element.objectId }))
      )
      .filter((piece) => piece.text !== ""),
  };
};
type SlideTexts = ReturnType<typeof textsOf>;

const lengthOf = ({ notes, texts }: SlideTexts) =>
  texts.reduce((sum, { text }) => sum + text.length, notes?.length ?? 0);

/** A slide's first `most` characters of text, its notes last, and no more than an answer holds. */
const cutTo = (slide: SlideTexts, most: number, room: number): SlideTexts => {
  let left = most;
  const take = (text: string) => {
    const kept = text.slice(0, fitting(text, left, room));
    left = kept.length < text.length ? 0 : left - kept.length;
    return kept;
  };
  const texts = slide.texts
    .map((piece) => ({ ...piece, text: take(piece.text) }))
    .filter((piece) => piece.text !== "");
  const notes = take(slide.notes ?? "");
  const cut = { ...slide, notes: notes === "" ? null : notes, texts };
  const bytes = bytesOf(JSON.stringify(cut));
  return bytes > room && most > 0
    ? cutTo(
        slide,
        Math.floor((Math.min(most, lengthOf(cut)) * room) / bytes / 1.1),
        room
      )
    : cut;
};

export const readPresentationLive = implement(
  readPresentation,
  ({ account, from_slide: from = 1, presentation_id }) =>
    Effect.gen(function* readPresentationHandler() {
      const log = yield* EvlogLogger;
      const { textLimit } = yield* settings.get;
      const deck = yield* presentationForRead(account, presentation_id, "read");
      const details = {
        presentation_id: deck.presentationId,
        slide_count: deck.slides?.length ?? 0,
        title: deck.title ?? "",
      };
      const room = roomForSlides(details, "truncated");
      if (room < 0) {
        return yield* tooLarge();
      }
      let left = textLimit;
      // Each slide takes a comma more than itself, the first one none.
      let bytes = room + 1;
      let isCut = false;
      const { next, taken: slides } = slidesFrom(
        deck.slides ?? [],
        from,
        Number.POSITIVE_INFINITY,
        (slide, isFirst) => {
          const whole = textsOf(slide);
          const texts = lengthOf(whole);
          bytes -= bytesOf(JSON.stringify(whole)) + 1;
          if (isCut || (!isFirst && (texts > left || bytes < 0))) {
            return;
          }
          if (texts > left || bytes < 0) {
            isCut = true;
            return cutTo(whole, textLimit, room);
          }
          left -= texts;
          return whole;
        }
      );
      if (isCut && bytesOf(JSON.stringify(slides[0])) > room) {
        return yield* tooLarge();
      }
      log.set({
        "google-slides": {
          presentation: deck.presentationId,
          slides: slides.length,
          truncated: isCut || next !== null,
        },
      });
      return {
        ...details,
        next_slide: next,
        slides,
        truncated: isCut || next !== null,
      };
    })
);

export const getPageLive = implement(
  getPage,
  ({ account, page_id, presentation_id }) =>
    Effect.gen(function* getPageHandler() {
      const log = yield* EvlogLogger;
      const { elementTextLimit } = yield* settings.get;
      const page = yield* byRoute({
        api: () =>
          service
            .send({
              account,
              method: "GET",
              ...pagePath(presentation_id, page_id),
            })
            .pipe(service.as(Page)),
        tools: () => pageByTools(account, presentation_id, page_id),
      }).pipe(onItsWay(service, account));
      const described = describedIn(page, elementTextLimit, MOST_BYTES);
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
