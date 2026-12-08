/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The batchUpdate requests the fake knows, as Google documents them. The fake decodes every
// request strictly, so a field Google does not have is refused, as Google refuses it.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Schema } from "effect";

const Dimension = Schema.Struct({
  magnitude: Schema.Finite,
  unit: Schema.Literals(["EMU", "PT"]),
});

const Transform = Schema.Struct({
  scaleX: Schema.Finite,
  scaleY: Schema.Finite,
  shearX: Schema.optionalKey(Schema.Finite),
  shearY: Schema.optionalKey(Schema.Finite),
  translateX: Schema.Finite,
  translateY: Schema.Finite,
  unit: Schema.Literals(["EMU", "PT"]),
});

export const ElementProperties = Schema.Struct({
  pageObjectId: Schema.String,
  size: Schema.optionalKey(
    Schema.Struct({
      height: Schema.optionalKey(Dimension),
      width: Schema.optionalKey(Dimension),
    })
  ),
  transform: Schema.optionalKey(Transform),
});

export const CellLocation = Schema.optionalKey(
  Schema.Struct({ columnIndex: Schema.Int, rowIndex: Schema.Int })
);

export const Range = Schema.Struct({
  endIndex: Schema.optionalKey(Schema.Int),
  startIndex: Schema.optionalKey(Schema.Int),
  type: Schema.Literals(["ALL", "FIXED_RANGE", "FROM_START_INDEX"]),
});

const objectId = Schema.optionalKey(Schema.String);

export const Request = Schema.Union([
  Schema.Struct({
    createSlide: Schema.Struct({
      insertionIndex: Schema.optionalKey(Schema.Int),
      objectId,
      slideLayoutReference: Schema.optionalKey(
        Schema.Union([
          Schema.Struct({ layoutId: Schema.String }),
          Schema.Struct({ predefinedLayout: Schema.String }),
        ])
      ),
    }),
  }),
  Schema.Struct({
    createShape: Schema.Struct({
      elementProperties: ElementProperties,
      objectId,
      shapeType: Schema.String,
    }),
  }),
  Schema.Struct({
    createImage: Schema.Struct({
      elementProperties: ElementProperties,
      objectId,
      url: Schema.String,
    }),
  }),
  Schema.Struct({
    createTable: Schema.Struct({
      columns: Schema.Int,
      elementProperties: ElementProperties,
      objectId,
      rows: Schema.Int,
    }),
  }),
  Schema.Struct({ deleteObject: Schema.Struct({ objectId: Schema.String }) }),
  Schema.Struct({
    duplicateObject: Schema.Struct({ objectId: Schema.String }),
  }),
  Schema.Struct({
    updateSlidesPosition: Schema.Struct({
      insertionIndex: Schema.Int,
      slideObjectIds: Schema.Array(Schema.String),
    }),
  }),
  Schema.Struct({
    updatePageElementTransform: Schema.Struct({
      applyMode: Schema.Literals(["ABSOLUTE", "RELATIVE"]),
      objectId: Schema.String,
      transform: Transform,
    }),
  }),
  Schema.Struct({
    insertText: Schema.Struct({
      cellLocation: CellLocation,
      insertionIndex: Schema.optionalKey(Schema.Int),
      objectId: Schema.String,
      text: Schema.String,
    }),
  }),
  Schema.Struct({
    deleteText: Schema.Struct({
      cellLocation: CellLocation,
      objectId: Schema.String,
      textRange: Range,
    }),
  }),
  Schema.Struct({
    updateTextStyle: Schema.Struct({
      cellLocation: CellLocation,
      fields: Schema.String,
      objectId: Schema.String,
      style: Schema.Record(Schema.String, Schema.Unknown),
      textRange: Range,
    }),
  }),
  Schema.Struct({
    replaceAllText: Schema.Struct({
      containsText: Schema.Struct({
        matchCase: Schema.optionalKey(Schema.Boolean),
        text: Schema.String,
      }),
      pageObjectIds: Schema.optionalKey(Schema.Array(Schema.String)),
      replaceText: Schema.String,
    }),
  }),
]);
export type Request = typeof Request.Type;

export const Body = Schema.Struct({
  requests: Schema.Array(Schema.Unknown),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.String })
  ),
});

export const CreateBody = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
});
