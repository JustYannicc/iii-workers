/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of Google Slides' answers this worker reads; everything else is dropped on decoding.
// Google leaves out a field whose value is zero or empty, so almost every field is optional.
import { Schema } from "effect";

// https://developers.google.com/workspace/slides/api/reference/rest/v1/Dimension
const Dimension = Schema.Struct({
  magnitude: Schema.optionalKey(Schema.Finite),
  unit: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/Size
const Size = Schema.Struct({
  height: Schema.optionalKey(Dimension),
  width: Schema.optionalKey(Dimension),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/other#AffineTransform
export const AffineTransform = Schema.Struct({
  scaleX: Schema.optionalKey(Schema.Finite),
  scaleY: Schema.optionalKey(Schema.Finite),
  shearX: Schema.optionalKey(Schema.Finite),
  shearY: Schema.optionalKey(Schema.Finite),
  translateX: Schema.optionalKey(Schema.Finite),
  translateY: Schema.optionalKey(Schema.Finite),
  unit: Schema.optionalKey(Schema.String),
});
export type AffineTransform = typeof AffineTransform.Type;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/text#TextContent
const Run = Schema.Struct({ content: Schema.optionalKey(Schema.String) });
export const TextContent = Schema.Struct({
  textElements: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        autoText: Schema.optionalKey(Run),
        textRun: Schema.optionalKey(Run),
      })
    )
  ),
});
export type TextContent = typeof TextContent.Type;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/shapes
const Shape = Schema.Struct({
  placeholder: Schema.optionalKey(
    Schema.Struct({ type: Schema.optionalKey(Schema.String) })
  ),
  shapeType: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(TextContent),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/tables
const Table = Schema.Struct({
  columns: Schema.optionalKey(Schema.Int),
  rows: Schema.optionalKey(Schema.Int),
  tableRows: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        tableCells: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              location: Schema.optionalKey(
                Schema.Struct({
                  columnIndex: Schema.optionalKey(Schema.Int),
                  rowIndex: Schema.optionalKey(Schema.Int),
                })
              ),
              text: Schema.optionalKey(TextContent),
            })
          )
        ),
      })
    )
  ),
});

/** The kinds of page element this worker tells apart; each is one field of a PageElement. */
export const KINDS = [
  ["shape", "shape"],
  ["table", "table"],
  ["image", "image"],
  ["video", "video"],
  ["line", "line"],
  ["elementGroup", "group"],
  ["wordArt", "word_art"],
  ["sheetsChart", "sheets_chart"],
  ["speakerSpotlight", "speaker_spotlight"],
] as const;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages#pageelement
export interface PageElement {
  readonly objectId: string;
  readonly size?: typeof Size.Type;
  readonly transform?: AffineTransform;
  readonly shape?: typeof Shape.Type;
  readonly table?: typeof Table.Type;
  readonly elementGroup?: { readonly children?: readonly PageElement[] };
  readonly image?: unknown;
  readonly video?: unknown;
  readonly line?: unknown;
  readonly wordArt?: unknown;
  readonly sheetsChart?: unknown;
  readonly speakerSpotlight?: unknown;
}
export const PageElement: Schema.Codec<PageElement> = Schema.Struct({
  elementGroup: Schema.optionalKey(
    Schema.Struct({
      children: Schema.optionalKey(
        Schema.Array(
          Schema.suspend((): Schema.Codec<PageElement> => PageElement)
        )
      ),
    })
  ),
  image: Schema.optionalKey(Schema.Unknown),
  line: Schema.optionalKey(Schema.Unknown),
  objectId: Schema.String,
  shape: Schema.optionalKey(Shape),
  sheetsChart: Schema.optionalKey(Schema.Unknown),
  size: Schema.optionalKey(Size),
  speakerSpotlight: Schema.optionalKey(Schema.Unknown),
  table: Schema.optionalKey(Table),
  transform: Schema.optionalKey(AffineTransform),
  video: Schema.optionalKey(Schema.Unknown),
  wordArt: Schema.optionalKey(Schema.Unknown),
});

// A slide's notes page: https://developers.google.com/workspace/slides/api/guides/notes
const NotesPage = Schema.Struct({
  notesProperties: Schema.optionalKey(
    Schema.Struct({ speakerNotesObjectId: Schema.optionalKey(Schema.String) })
  ),
  objectId: Schema.optionalKey(Schema.String),
  pageElements: Schema.optionalKey(Schema.Array(PageElement)),
});

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages#Page
export const Page = Schema.Struct({
  layoutProperties: Schema.optionalKey(
    Schema.Struct({
      displayName: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    })
  ),
  objectId: Schema.String,
  pageElements: Schema.optionalKey(Schema.Array(PageElement)),
  pageType: Schema.optionalKey(Schema.String),
  revisionId: Schema.optionalKey(Schema.String),
  slideProperties: Schema.optionalKey(
    Schema.Struct({
      isSkipped: Schema.optionalKey(Schema.Boolean),
      layoutObjectId: Schema.optionalKey(Schema.String),
      notesPage: Schema.optionalKey(NotesPage),
    })
  ),
});
export type Page = typeof Page.Type;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations#Presentation
export const Presentation = Schema.Struct({
  layouts: Schema.optionalKey(Schema.Array(Page)),
  locale: Schema.optionalKey(Schema.String),
  pageSize: Schema.optionalKey(Size),
  presentationId: Schema.String,
  revisionId: Schema.optionalKey(Schema.String),
  slides: Schema.optionalKey(Schema.Array(Page)),
  title: Schema.optionalKey(Schema.String),
});
export type Presentation = typeof Presentation.Type;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate#response-body
export const BatchUpdateAnswer = Schema.Struct({
  presentationId: Schema.String,
  replies: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.Json))
  ),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.optionalKey(Schema.String) })
  ),
});
export type BatchUpdateAnswer = typeof BatchUpdateAnswer.Type;

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/getThumbnail#response-body
export const Thumbnail = Schema.Struct({
  contentUrl: Schema.String,
  height: Schema.Int,
  width: Schema.Int,
});
