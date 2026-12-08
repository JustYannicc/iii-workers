// A fake of the Google Slides API for the stand-in (packages/google-suite/live): each account has
// one two-slide deck, kept in memory and changed by batchUpdate, answered in the shapes Google
// documents (lengths in EMU, text ending in a newline). Requests are decoded strictly, so a field
// Google does not know is refused. Only what this worker sends is here.
// https://developers.google.com/workspace/slides/api/reference/rest
import { Schema } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import {
  applyOne,
  EMU,
  newId,
  notesId,
  RefusedError,
  titleSlide,
} from "./deck.ts";
import type { Deck, Element, Slide } from "./deck.ts";
import { Body, CreateBody, Request } from "./google-requests.ts";
import { applyMore, MoreRequest } from "./more-requests.ts";

const seed = (account: string): Deck => {
  const second = titleSlide("slide_two", "What we ship", null);
  second.elements.push({
    cells: [
      ["Item", "When"],
      ["Search", "May"],
    ],
    height: 120,
    id: "table_one",
    kind: "table",
    scaleX: 1,
    scaleY: 1,
    width: 400,
    x: 60,
    y: 160,
  });
  return {
    id: `deck-${account}`,
    revision: 1,
    slides: [
      titleSlide("p", "Quarterly plan", "Open with the numbers."),
      second,
    ],
    title: `Deck of ${account}`,
  };
};

const accounts = new Map<string, Map<string, Deck>>();
const decksOf = (account: string) => {
  const known =
    accounts.get(account) ?? new Map([[`deck-${account}`, seed(account)]]);
  accounts.set(account, known);
  return known;
};

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/text#TextContent
const text = (value: string) => ({
  textElements: [
    { endIndex: value.length + 1, paragraphMarker: {}, startIndex: 0 },
    {
      endIndex: value.length + 1,
      startIndex: 0,
      textRun: { content: `${value}\n`, style: {} },
    },
  ],
});

const dimension = (points: number) => ({
  magnitude: points * EMU,
  unit: "EMU",
});

const kindJson = (
  element: Element,
  render: (child: Element) => Record<string, unknown>
): Record<string, unknown> => {
  if (element.kind === "group") {
    return {
      elementGroup: { children: (element.children ?? []).map(render) },
    };
  }
  if (element.kind === "line") {
    return {
      line: {
        lineCategory: element.category ?? "STRAIGHT",
        lineType: "STRAIGHT_LINE",
      },
    };
  }
  if (element.kind === "video") {
    return { video: { id: element.videoId ?? "", source: "YOUTUBE" } };
  }
  if (element.kind === "image") {
    return {
      image: {
        contentUrl: "https://lh3.example.com/image",
        sourceUrl: "https://example.com/image.png",
      },
    };
  }
  if (element.kind === "table") {
    const cells = element.cells ?? [];
    return {
      table: {
        columns: cells[0]?.length ?? 0,
        rows: cells.length,
        tableRows: cells.map((row, rowIndex) => ({
          tableCells: row.map((cell, columnIndex) => ({
            location: { columnIndex, rowIndex },
            ...(cell === "" ? {} : { text: text(cell) }),
          })),
        })),
      },
    };
  }
  return {
    shape: {
      shapeType: element.shapeType ?? "TEXT_BOX",
      ...(element.placeholder === undefined
        ? {}
        : { placeholder: { type: element.placeholder } }),
      ...(element.text === undefined || element.text === ""
        ? {}
        : { text: text(element.text) }),
    },
  };
};

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages#pageelement
const elementJson = (element: Element): Record<string, unknown> => ({
  objectId: element.id,
  ...(element.title === undefined ? {} : { title: element.title }),
  ...(element.description === undefined
    ? {}
    : { description: element.description }),
  size: {
    height: dimension(element.height),
    width: dimension(element.width),
  },
  transform: {
    scaleX: element.scaleX,
    scaleY: element.scaleY,
    translateX: element.x * EMU,
    translateY: element.y * EMU,
    unit: "EMU",
  },
  ...kindJson(element, elementJson),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages#Page
const slideJson = (slide: Slide) => ({
  objectId: slide.id,
  pageElements: slide.elements.map(elementJson),
  pageType: "SLIDE",
  ...(slide.background === undefined
    ? {}
    : {
        pageProperties: {
          pageBackgroundFill: {
            solidFill: { color: { rgbColor: slide.background } },
          },
        },
      }),
  slideProperties: {
    ...(slide.skipped === true ? { isSkipped: true } : {}),
    layoutObjectId: slide.layout,
    masterObjectId: "master",
    notesPage: {
      notesProperties: { speakerNotesObjectId: notesId(slide) },
      objectId: `${slide.id}:notes`,
      pageElements:
        slide.notes === null
          ? []
          : [
              {
                objectId: notesId(slide),
                shape: {
                  placeholder: { type: "BODY" },
                  shapeType: "TEXT_BOX",
                  ...(slide.notes === "" ? {} : { text: text(slide.notes) }),
                },
              },
            ],
      pageType: "NOTES",
    },
  },
});

const layout = (id: string, name: string, displayName: string) => ({
  layoutProperties: { displayName, masterObjectId: "master", name },
  objectId: id,
  pageType: "LAYOUT",
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations#Presentation
const deckJson = (deck: Deck) => ({
  layouts: [
    layout("layout_title", "TITLE", "Title slide"),
    layout("layout_blank", "BLANK", "Blank"),
  ],
  locale: "en",
  pageSize: { height: dimension(405), width: dimension(720) },
  presentationId: deck.id,
  revisionId: `rev${deck.revision}`,
  slides: deck.slides.map(slideJson),
  title: deck.title,
});

const refuse = (status: number, message: string) => ({
  body: { error: { code: status, message, status: "INVALID_ARGUMENT" } },
  status,
});

const noRoute = (method: string, path: string) =>
  refuse(404, `The stand-in has no route for ${method} ${path}.`);

const strict = { onExcessProperty: "error" } as const;

// The requests of more-requests.ts first, then the rest; a request neither knows is refused.
const applyEither = (deck: Deck, request: unknown) => {
  const more = Schema.decodeUnknownResult(MoreRequest, strict)(request);
  return more._tag === "Success"
    ? applyMore(deck, more.success)
    : applyOne(deck, Schema.decodeUnknownSync(Request, strict)(request));
};

const batchUpdate = (decks: Map<string, Deck>, deck: Deck, body: unknown) => {
  // All or nothing, as Google does: work on a copy and keep it only if every request applied.
  const copy = structuredClone(deck);
  try {
    const given = Schema.decodeUnknownSync(Body, strict)(body);
    const required = given.writeControl?.requiredRevisionId;
    if (required !== undefined && required !== `rev${deck.revision}`) {
      return refuse(
        400,
        "The required revision ID does not match the latest revision."
      );
    }
    const replies = given.requests.map((request) => applyEither(copy, request));
    copy.revision += 1;
    decks.set(deck.id, copy);
    return {
      body: {
        presentationId: deck.id,
        replies,
        writeControl: { requiredRevisionId: `rev${copy.revision}` },
      },
      status: 200,
    };
  } catch (error) {
    if (error instanceof RefusedError || Schema.isSchemaError(error)) {
      return refuse(400, `Invalid requests: ${error.message}`);
    }
    throw error;
  }
};

const SIZES: Readonly<Record<string, number>> = {
  LARGE: 1600,
  MEDIUM: 800,
  SMALL: 200,
};

// presentations.pages.get, or its thumbnail.
const pageAnswer = (
  deck: Deck,
  id: string,
  asked: { readonly thumbnail: boolean; readonly size: string | undefined }
) => {
  const slide = deck.slides.find((each) => each.id === id);
  if (slide === undefined) {
    return refuse(404, `Invalid requests: page ${id} not found.`);
  }
  if (!asked.thumbnail) {
    return { body: slideJson(slide), status: 200 };
  }
  const width = SIZES[asked.size ?? "LARGE"] ?? 1600;
  return {
    body: {
      contentUrl: `https://lh7.example.com/slides/${deck.id}/${id}.png`,
      height: Math.round((width * 9) / 16),
      width,
    },
    status: 200,
  };
};

const PATH =
  /^\/v1\/presentations\/(?<deck>[^/:]+)(?<batch>:batchUpdate)?(?:\/pages\/(?<page>[^/]+)(?<thumbnail>\/thumbnail)?)?$/u;

const fake: Fake = {
  answer: ({ account, body, method, path, query }) => {
    const decks = decksOf(account);
    if (method === "POST" && path === "/v1/presentations") {
      const id = newId("deck");
      const deck: Deck = {
        id,
        revision: 1,
        slides: [titleSlide("p", "", null)],
        title:
          Schema.decodeUnknownSync(CreateBody)(body).title ??
          "Untitled presentation",
      };
      decks.set(id, deck);
      return { body: deckJson(deck), status: 200 };
    }
    const match = PATH.exec(path);
    const deck = decks.get(decodeURIComponent(match?.groups?.deck ?? ""));
    if (match === null || deck === undefined) {
      return match === null
        ? noRoute(method, path)
        : refuse(404, "Requested entity was not found.");
    }
    const { batch, page, thumbnail } = match.groups ?? {};
    if (method === "POST" && batch !== undefined) {
      return batchUpdate(decks, deck, body);
    }
    if (method !== "GET" || batch !== undefined) {
      return noRoute(method, path);
    }
    if (page === undefined) {
      return { body: deckJson(deck), status: 200 };
    }
    return pageAnswer(deck, decodeURIComponent(page), {
      size: query?.["thumbnailProperties.thumbnailSize"],
      thumbnail: thumbnail !== undefined,
    });
  },
  service: "google-slides",
};

export default fake;
