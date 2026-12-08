// The handlers of a document's make-up: each one batchUpdate request (batch.ts), its reply read
// where Google answers with what it made.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/response
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  at,
  edit,
  fieldsOf,
  one,
  prefixed,
  rangeOf,
  replied,
  where,
} from "./batch.ts";
import {
  createFooter,
  createFootnote,
  createHeader,
  createTab,
  deleteFooter,
  deleteHeader,
  deletePositionedObject,
  deleteTab,
  insertSectionBreak,
  replaceImage,
  updateDocumentStyle,
  updateNamedStyle,
  updateSectionStyle,
  updateTab,
} from "./structure.ts";

export const updateDocumentStyleLive = implement(updateDocumentStyle, (input) =>
  one(input, {
    updateDocumentStyle: {
      documentStyle: input.style,
      fields: fieldsOf(input.style, input.fields),
      ...given({ tabId: input.tab_id }),
    },
  })
);

export const updateNamedStyleLive = implement(updateNamedStyle, (input) =>
  one(input, {
    updateNamedStyle: {
      // Google wants namedStyleType in every mask, but "*" alone already names every field.
      fields:
        input.fields?.trim() === "*"
          ? "*"
          : [
              "namedStyleType",
              ...(input.fields === undefined
                ? [
                    ...prefixed("textStyle", input.text_style),
                    ...prefixed("paragraphStyle", input.paragraph_style),
                  ]
                : input.fields
                    .split(",")
                    .map((field) => field.trim())
                    .filter(
                      (field) => field !== "" && field !== "namedStyleType"
                    )),
            ].join(","),
      namedStyle: given({
        namedStyleType: input.named_style_type,
        paragraphStyle: input.paragraph_style,
        textStyle: input.text_style,
      }),
      ...given({ tabId: input.tab_id }),
    },
  })
);

export const insertSectionBreakLive = implement(insertSectionBreak, (input) =>
  one(input, {
    insertSectionBreak: {
      sectionType: input.type ?? "NEXT_PAGE",
      ...where(input.index, input),
    },
  })
);

export const updateSectionStyleLive = implement(updateSectionStyle, (input) =>
  one(input, {
    updateSectionStyle: {
      fields: fieldsOf(input.style, input.fields),
      range: rangeOf(input),
      sectionStyle: input.style,
    },
  })
);

const sectionOf = (input: {
  readonly section_break_index?: number | undefined;
  readonly tab_id?: string | undefined;
}) =>
  // A header has no tab of its own: it is the tab of the section break it starts at, the first
  // one (index 0) when no section is named.
  input.section_break_index === undefined && input.tab_id === undefined
    ? {}
    : { sectionBreakLocation: at(input.section_break_index ?? 0, input) };

const HeaderReply = Schema.Struct({
  createHeader: Schema.Struct({ headerId: Schema.String }),
});
const FooterReply = Schema.Struct({
  createFooter: Schema.Struct({ footerId: Schema.String }),
});
const FootnoteReply = Schema.Struct({
  createFootnote: Schema.Struct({ footnoteId: Schema.String }),
});

export const createHeaderLive = implement(createHeader, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      { createHeader: { type: "DEFAULT", ...sectionOf(input) } },
    ]);
    const reply = yield* replied(replies, HeaderReply);
    return { ...edited, header_id: reply.createHeader.headerId };
  })
);

export const createFooterLive = implement(createFooter, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      { createFooter: { type: "DEFAULT", ...sectionOf(input) } },
    ]);
    const reply = yield* replied(replies, FooterReply);
    return { ...edited, footer_id: reply.createFooter.footerId };
  })
);

export const deleteHeaderLive = implement(deleteHeader, (input) =>
  one(input, {
    deleteHeader: given({ headerId: input.header_id, tabId: input.tab_id }),
  })
);

export const deleteFooterLive = implement(deleteFooter, (input) =>
  one(input, {
    deleteFooter: given({ footerId: input.footer_id, tabId: input.tab_id }),
  })
);

export const createFootnoteLive = implement(createFootnote, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      { createFootnote: where(input.index, input) },
    ]);
    const reply = yield* replied(replies, FootnoteReply);
    return { ...edited, footnote_id: reply.createFootnote.footnoteId };
  })
);

const tabPropertiesOf = (input: {
  readonly title?: string | undefined;
  readonly icon_emoji?: string | undefined;
  readonly index?: number | undefined;
  readonly parent_tab_id?: string | undefined;
}) =>
  given({
    iconEmoji: input.icon_emoji,
    index: input.index,
    parentTabId: input.parent_tab_id,
    title: input.title,
  });

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#TabProperties
const TabReply = Schema.Struct({
  addDocumentTab: Schema.Struct({
    tabProperties: Schema.Struct({
      iconEmoji: Schema.optionalKey(Schema.String),
      index: Schema.optionalKey(Schema.Int),
      nestingLevel: Schema.optionalKey(Schema.Int),
      parentTabId: Schema.optionalKey(Schema.String),
      tabId: Schema.String,
      title: Schema.optionalKey(Schema.String),
    }),
  }),
});

export const createTabLive = implement(createTab, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      { addDocumentTab: { tabProperties: tabPropertiesOf(input) } },
    ]);
    const made = (yield* replied(replies, TabReply)).addDocumentTab
      .tabProperties;
    return {
      ...edited,
      tab: {
        icon_emoji: made.iconEmoji ?? null,
        index: made.index ?? 0,
        nesting_level: made.nestingLevel ?? 0,
        parent_tab_id: made.parentTabId ?? null,
        tab_id: made.tabId,
        title: made.title ?? "",
      },
    };
  })
);

export const updateTabLive = implement(updateTab, (input) => {
  const properties = tabPropertiesOf(input);
  return one(input, {
    updateDocumentTabProperties: {
      fields: Object.keys(properties).join(","),
      tabProperties: { ...properties, tabId: input.tab_id },
    },
  });
});

export const deleteTabLive = implement(deleteTab, (input) =>
  one(input, { deleteTab: { tabId: input.tab_id } })
);

export const replaceImageLive = implement(replaceImage, (input) =>
  one(input, {
    replaceImage: {
      imageObjectId: input.object_id,
      uri: input.uri,
      // Google's only method: fill the old image's box and crop what is over.
      imageReplaceMethod: "CENTER_CROP",
      ...given({ tabId: input.tab_id }),
    },
  })
);

export const deletePositionedObjectLive = implement(
  deletePositionedObject,
  (input) =>
    one(input, {
      deletePositionedObject: given({
        objectId: input.object_id,
        tabId: input.tab_id,
      }),
    })
);

export const structureHandlers = [
  updateDocumentStyleLive,
  updateNamedStyleLive,
  insertSectionBreakLive,
  updateSectionStyleLive,
  createHeaderLive,
  createFooterLive,
  deleteHeaderLive,
  deleteFooterLive,
  createFootnoteLive,
  createTabLive,
  updateTabLive,
  deleteTabLive,
  replaceImageLive,
  deletePositionedObjectLive,
] as const;
