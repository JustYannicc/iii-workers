// The fake's answers to requests that change the body's content and look: text, images, tables,
// breaks, named ranges and styles. Each takes the request's own object and answers its reply.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";

import type { Doc } from "./model.ts";
import {
  BREAK,
  count,
  deleteIn,
  fresh,
  IMAGE,
  insertAt,
  rangeIn,
  RefusedError,
  SECTION,
  splice,
  TABLE,
  tableAt,
} from "./model.ts";

type Applier = (doc: Doc, body: unknown) => unknown;
const decode = Schema.decodeUnknownSync;

const Fielded = Schema.Struct({ fields: Schema.optionalKey(Schema.String) });

/** A style change: checked and counted, not drawn. */
const styled =
  (needsRange: boolean): Applier =>
  (doc, body) => {
    const { fields } = decode(Fielded)(body);
    if (fields === "") {
      throw new RefusedError("At least one field must be listed in 'fields'.");
    }
    if (needsRange) {
      rangeIn(
        doc,
        decode(Schema.Struct({ range: Schema.Unknown }))(body).range
      );
    }
    doc.styled += 1;
    return {};
  };

const ByName = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  namedRangeId: Schema.optionalKey(Schema.String),
  namedRangeName: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
});
const named = (body: typeof ByName.Type) => (range: Doc["ranges"][number]) =>
  body.namedRangeId === undefined
    ? range.name === (body.name ?? body.namedRangeName)
    : range.id === body.namedRangeId;

const TableAt = Schema.Struct({
  tableStartLocation: Schema.Struct({ index: Schema.Int }),
});
const CellAt = Schema.Struct({ tableCellLocation: TableAt });

/** A change to a table's rows or columns. */
const resize =
  (rows: number, columns: number): Applier =>
  (doc, body) => {
    const { index } = decode(CellAt)(body).tableCellLocation.tableStartLocation;
    const table = tableAt(doc, index);
    table.rows += rows;
    table.columns += columns;
    if (table.rows === 0 || table.columns === 0) {
      throw new RefusedError(
        "The fake does not delete a table by its last row."
      );
    }
    return {};
  };

/** A change to a table that is counted, not drawn. */
const tableStyled: Applier = (doc, body) => {
  const start =
    decode(
      Schema.Struct({
        tableStartLocation: Schema.optionalKey(
          TableAt.fields.tableStartLocation
        ),
      })
    )(body).tableStartLocation?.index ??
    decode(
      Schema.Struct({
        tableRange: Schema.Struct({ tableCellLocation: TableAt }),
      })
    )(body).tableRange.tableCellLocation.tableStartLocation.index;
  tableAt(doc, start);
  doc.styled += 1;
  return {};
};

export const content: Readonly<Record<string, Applier>> = {
  createNamedRange: (doc, body) => {
    const request = decode(
      Schema.Struct({ name: Schema.String, range: Schema.Unknown })
    )(body);
    const range = rangeIn(doc, request.range);
    const id = fresh("kix.range");
    doc.ranges.push({
      end: range.endIndex,
      id,
      name: request.name,
      start: range.startIndex,
    });
    return { createNamedRange: { namedRangeId: id } };
  },
  createParagraphBullets: styled(true),
  deleteContentRange: (doc, body) => {
    deleteIn(doc, decode(Schema.Struct({ range: Schema.Unknown }))(body).range);
    return {};
  },
  deleteNamedRange: (doc, body) => {
    const match = named(decode(ByName)(body));
    doc.ranges = doc.ranges.filter((range) => !match(range));
    return {};
  },
  deleteParagraphBullets: styled(true),
  deleteTableColumn: resize(0, -1),
  deleteTableRow: resize(-1, 0),
  insertInlineImage: (doc, body) => {
    const { uri } = decode(Schema.Struct({ uri: Schema.String }))(body);
    if (!/^https?:\/\//u.test(uri)) {
      throw new RefusedError("The image could not be retrieved.");
    }
    const index = insertAt(doc, body, IMAGE);
    const objectId = fresh("kix.image");
    doc.images.splice(count(doc.text, IMAGE, index - 1), 0, objectId);
    return { insertInlineImage: { objectId } };
  },
  insertPageBreak: (doc, body) => {
    insertAt(doc, body, `${BREAK}\n`);
    return {};
  },
  insertSectionBreak: (doc, body) => {
    insertAt(doc, body, `\n${SECTION}`);
    return {};
  },
  insertTable: (doc, body) => {
    const size = decode(
      Schema.Struct({ columns: Schema.Int, rows: Schema.Int })
    )(body);
    const index = insertAt(doc, body, `\n${TABLE}`);
    doc.tables.splice(count(doc.text, TABLE, index), 0, { ...size });
    return {};
  },
  insertTableColumn: resize(0, 1),
  insertTableRow: resize(1, 0),
  insertText: (doc, body) => {
    insertAt(
      doc,
      body,
      decode(Schema.Struct({ text: Schema.String }))(body).text
    );
    return {};
  },
  mergeTableCells: tableStyled,
  pinTableHeaderRows: tableStyled,
  replaceAllText: (doc, body) => {
    const request = decode(
      Schema.Struct({
        containsText: Schema.Struct({
          matchCase: Schema.optionalKey(Schema.Boolean),
          searchByRegex: Schema.optionalKey(Schema.Boolean),
          text: Schema.String,
        }),
        replaceText: Schema.String,
      })
    )(body);
    const { matchCase, searchByRegex, text } = request.containsText;
    const pattern = new RegExp(
      searchByRegex === true
        ? text
        : text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
      matchCase === true ? "gu" : "giu"
    );
    const hits = [...doc.text.matchAll(pattern)].toReversed();
    for (const hit of hits) {
      splice(doc, hit.index + 1, hit[0].length, request.replaceText);
    }
    return hits.length === 0
      ? { replaceAllText: {} }
      : { replaceAllText: { occurrencesChanged: hits.length } };
  },
  replaceNamedRangeContent: (doc, body) => {
    const request = decode(ByName)(body);
    const hits = doc.ranges.filter(named(request));
    if (request.namedRangeId !== undefined && hits.length === 0) {
      throw new RefusedError(`No named range with id ${request.namedRangeId}.`);
    }
    const text = request.text ?? "";
    for (const range of hits.toReversed()) {
      const { start } = range;
      splice(doc, start, range.end - start, text);
      range.start = start;
      range.end = start + text.length;
    }
    return {};
  },
  unmergeTableCells: tableStyled,
  updateDocumentStyle: (doc, body) => {
    const request = decode(
      Schema.Struct({
        documentStyle: Schema.Record(Schema.String, Schema.Unknown),
      })
    )(body);
    Object.assign(doc.documentStyle, request.documentStyle);
    return {};
  },
  updateNamedStyle: styled(false),
  updateParagraphStyle: styled(true),
  updateSectionStyle: styled(true),
  updateTableCellStyle: tableStyled,
  updateTableColumnProperties: tableStyled,
  updateTableRowStyle: tableStyled,
  updateTextStyle: styled(true),
};
