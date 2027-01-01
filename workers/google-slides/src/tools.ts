// https://developers.google.com/workspace/slides/api/reference/mcp
import { defineTools } from "connect/tools";
import { Effect, Schema } from "effect";
import { toolContent } from "google-suite/tool-content";

import { Page, Presentation } from "./google.ts";
import { service, TOOL_MARKS } from "./service.ts";

export const slidesTools = defineTools(service.service, TOOL_MARKS);

// A description needs every kind of element, but only the id of the notes shape.
const pageFields = [
  "objectId",
  "pageType",
  "pageElements",
  "slideProperties(layoutObjectId,isSkipped,notesPage.notesProperties.speakerNotesObjectId)",
];

const fields = {
  describe: [
    "presentationId",
    "title",
    "locale",
    "revisionId",
    "pageSize",
    "layouts(objectId,layoutProperties(name,displayName))",
    `slides(${pageFields.join(",")})`,
  ],
  read: [
    "presentationId",
    "title",
    "slides.objectId",
    "slides.pageElements(objectId,shape.text,table.tableRows,elementGroup.children)",
    "slides.slideProperties.notesPage(notesProperties.speakerNotesObjectId,pageElements(objectId,shape.text,elementGroup.children))",
  ],
};

export const presentationByTools = (
  account: string | undefined,
  presentationId: string,
  view: keyof typeof fields
) =>
  slidesTools
    .callTool(
      "read_presentation",
      { account, arguments: { fields: fields[view], presentationId } },
      toolContent(
        Presentation.check(
          Schema.makeFilter((deck) => deck.presentationId === presentationId)
        )
      )
    )
    .pipe(Effect.map(({ content }) => content));

export const pageByTools = (
  account: string | undefined,
  presentationId: string,
  pageId: string
) =>
  slidesTools
    .callTool(
      "read_slide_page",
      { account, arguments: { fields: pageFields, pageId, presentationId } },
      toolContent(
        Page.check(Schema.makeFilter((page) => page.objectId === pageId))
      )
    )
    .pipe(Effect.map(({ content }) => content));
