// What a part of a workbook may be: by its name, by what a relationship calls it and by its content
// type. A reader may go by any of the three, so all have to be known, and none may stand for a
// pivot table, a link to another workbook, a data connection, a macro or anything else left out.

export const XML_NAME = /\.(?:xml|rels|vml)$/iu;

/** The element each part begins with; undefined for one whose own is anybody's. */
const PARTS: readonly (readonly [RegExp, string | undefined])[] = [
  [/^\[content_types\]\.xml$/u, "types"],
  [/^(?:[a-z]+\/)*_rels\/[\w-]*(?:\.(?:xml|vml))?\.rels$/u, "relationships"],
  [/^docprops\/(?:app|custom)\.xml$/u, "properties"],
  [/^docprops\/core\.xml$/u, "coreproperties"],
  [/^docmetadata\/labelinfo\.xml$/u, "labellist"],
  [/^customxml\/item\d*\.xml$/u, undefined],
  [/^customxml\/itemprops\d*\.xml$/u, "datastoreitem"],
  [/^xl\/featurepropertybag\/featurepropertybag\.xml$/u, "featurepropertybags"],
  [/^xl\/workbook\.xml$/u, "workbook"],
  [/^xl\/styles\.xml$/u, "stylesheet"],
  [/^xl\/sharedstrings\.xml$/u, "sst"],
  [/^xl\/calcchain\.xml$/u, "calcchain"],
  [/^xl\/metadata\.xml$/u, "metadata"],
  [/^xl\/theme\/theme\d*\.xml$/u, "theme"],
  [/^xl\/worksheets\/sheet\d*\.xml$/u, "worksheet"],
  [/^xl\/chartsheets\/sheet\d*\.xml$/u, "chartsheet"],
  [/^xl\/tables\/table\d*\.xml$/u, "table"],
  [/^xl\/drawings\/drawing\d*\.xml$/u, "wsdr"],
  [/^xl\/drawings\/(?:vmldrawing|commentsdrawing)\d*\.vml$/u, "xml"],
  [/^xl\/charts\/chart\d*\.xml$/u, "chartspace"],
  [/^xl\/charts\/style\d*\.xml$/u, "chartstyle"],
  [/^xl\/charts\/colors\d*\.xml$/u, "colorstyle"],
  [/^xl\/(?:comments\d*|comments\/comment\d*)\.xml$/u, "comments"],
  [/^xl\/threadedcomments\/threadedcomment\d*\.xml$/u, "threadedcomments"],
  [/^xl\/persons\/person\d*\.xml$/u, "personlist"],
];
/** Parts nobody reads as XML. */
const OTHERS = [
  /^docprops\/thumbnail\.(?:emf|jpe?g|png|wmf)$/u,
  /^xl\/media\/[\w-]+\.(?:bmp|emf|gif|jpe?g|png|tiff?|wmf)$/u,
  /^xl\/printersettings\/printersettings\d*\.bin$/u,
];

/** The element a part of this name has to begin with, all in small letters. */
export const rootOf = (name: string) =>
  PARTS.find(([part]) => part.test(name))?.[1];
export const isKnownPart = (name: string) =>
  PARTS.some(([part]) => part.test(name)) ||
  OTHERS.some((part) => part.test(name));

const OFFICE = [
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/",
];
const of = (names: string) => names.trim().split(/\s+/u);
export const HYPERLINKS: ReadonlySet<string> = new Set(
  OFFICE.map((office) => `${office}hyperlink`)
);
const XML_RELATIONS: ReadonlySet<string> = new Set([
  ...OFFICE.flatMap((office) =>
    of(`
      calcChain chart chartsheet comments custom-properties customProperties customXml
      customXmlProps drawing extended-properties extendedProperties officeDocument sharedStrings
      sheetMetadata styles table theme vmlDrawing worksheet
    `).map((name) => `${office}${name}`)
  ),
  "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  // Some versions of LibreOffice write it so.
  "http://schemas.openxmlformats.org/officedocument/2006/relationships/metadata/core-properties",
  "http://schemas.microsoft.com/office/2011/relationships/chartColorStyle",
  "http://schemas.microsoft.com/office/2011/relationships/chartStyle",
  "http://schemas.microsoft.com/office/2017/10/relationships/person",
  "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment",
  "http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels",
  "http://schemas.microsoft.com/office/2022/11/relationships/FeaturePropertyBag",
]);
const OTHER_RELATIONS: ReadonlySet<string> = new Set([
  ...OFFICE.flatMap((office) => [`${office}image`, `${office}printerSettings`]),
  "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail",
]);

/** Whether a part of this name may be what a relationship calls it. */
export const isKnownRelation = (type: string, target: string) =>
  XML_NAME.test(target) ? XML_RELATIONS.has(type) : OTHER_RELATIONS.has(type);

const PRINTER =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings";
const XML_TYPES: ReadonlySet<string> = new Set([
  "application/xml",
  "text/xml",
  "application/vnd.ms-excel.featurepropertybag+xml",
  "application/vnd.ms-excel.person+xml",
  "application/vnd.ms-excel.threadedcomments+xml",
  "application/vnd.ms-office.chartcolorstyle+xml",
  "application/vnd.ms-office.chartstyle+xml",
  "application/vnd.ms-office.classificationlabels+xml",
  "application/vnd.openxmlformats-officedocument.vmlDrawing",
  "application/vnd.openxmlformats-package.core-properties+xml",
  "application/vnd.openxmlformats-package.relationships+xml",
  ...of(`
    custom-properties customXmlProperties drawing drawingml.chart extended-properties
    spreadsheetml.calcChain spreadsheetml.chartsheet spreadsheetml.comments
    spreadsheetml.sharedStrings spreadsheetml.sheet.main spreadsheetml.sheetMetadata
    spreadsheetml.styles spreadsheetml.table spreadsheetml.worksheet theme
  `).map((name) => `application/vnd.openxmlformats-officedocument.${name}+xml`),
]);
/** Whether a part of this name, or every one with this ending, may be of this content type. */
export const isKnownType = (type: string, name: string) =>
  XML_NAME.test(name)
    ? XML_TYPES.has(type)
    : type === PRINTER ||
      /^image\/[\w.+-]+$/u.test(type) ||
      // LibreOffice 25.8 and later name the type with fonts or without. A font itself is no known part.
      type === "application/x-fontdata";
