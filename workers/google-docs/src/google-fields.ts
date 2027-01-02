// The fields of the requests this worker takes in Google's own words, at any depth: Google's discovery
// document of 17 December 2026 without what only its answers have.
// https://docs.googleapis.com/$discovery/rest?version=v1
import { Schema } from "effect";
import {
  fieldNames,
  fieldTable,
  resetIn,
  resetsSaid,
  whyNotTaken,
} from "google-suite/fields";

const FIELDS = fieldTable(`
    Request: addDocumentTab=AddDocumentTabRequest
      createDropdownDefinition=CreateDropdownDefinitionRequest createFooter=CreateFooterRequest
      createFootnote=CreateFootnoteRequest createHeader=CreateHeaderRequest
      createNamedRange=CreateNamedRangeRequest
      createParagraphBullets=CreateParagraphBulletsRequest
      deleteContentRange=DeleteContentRangeRequest deleteFooter=DeleteFooterRequest
      deleteHeader=DeleteHeaderRequest deleteParagraphBullets=DeleteParagraphBulletsRequest
      deletePositionedObject=DeletePositionedObjectRequest deleteTab=DeleteTabRequest
      deleteTableColumn=DeleteTableColumnRequest deleteTableRow=DeleteTableRowRequest
      insertDate=InsertDateRequest insertDropdown=InsertDropdownRequest
      insertInlineImage=InsertInlineImageRequest insertPageBreak=InsertPageBreakRequest
      insertRichLink=InsertRichLinkRequest insertSectionBreak=InsertSectionBreakRequest
      insertTable=InsertTableRequest insertTableColumn=InsertTableColumnRequest
      insertTableRow=InsertTableRowRequest insertText=InsertTextRequest
      mergeTableCells=MergeTableCellsRequest pinTableHeaderRows=PinTableHeaderRowsRequest
      replaceAllText=ReplaceAllTextRequest replaceImage=ReplaceImageRequest
      replaceNamedRangeContent=ReplaceNamedRangeContentRequest
      unmergeTableCells=UnmergeTableCellsRequest updateDocumentStyle=UpdateDocumentStyleRequest
      updateDocumentTabProperties=UpdateDocumentTabPropertiesRequest
      updateDropdownProperties=UpdateDropdownPropertiesRequest
      updateNamedStyle=UpdateNamedStyleRequest updateParagraphStyle=UpdateParagraphStyleRequest
      updateSectionStyle=UpdateSectionStyleRequest
      updateTableCellStyle=UpdateTableCellStyleRequest
      updateTableColumnProperties=UpdateTableColumnPropertiesRequest
      updateTableRowStyle=UpdateTableRowStyleRequest updateTextStyle=UpdateTextStyleRequest
    AddDocumentTabRequest: tabProperties=TabProperties
    Background: color=OptionalColor
    BookmarkLink: id tabId
    Color: rgbColor=RgbColor
    CreateDropdownDefinitionRequest: dropdownDefinition=DropdownDefinition tabId
    CreateFooterRequest: sectionBreakLocation=Location type
    CreateFootnoteRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location
    CreateHeaderRequest: sectionBreakLocation=Location type
    CreateNamedRangeRequest: name range=Range
    CreateParagraphBulletsRequest: bulletPreset range=Range
    DateElementProperties: dateFormat displayText locale timeFormat timeZoneId timestamp
    DeleteContentRangeRequest: range=Range
    DeleteFooterRequest: footerId tabId
    DeleteHeaderRequest: headerId tabId
    DeleteParagraphBulletsRequest: range=Range
    DeletePositionedObjectRequest: objectId tabId
    DeleteTabRequest: tabId
    DeleteTableColumnRequest: tableCellLocation=TableCellLocation
    DeleteTableRowRequest: tableCellLocation=TableCellLocation
    Dimension: magnitude unit
    DocumentFormat: documentMode
    DocumentStyle: background=Background defaultFooterId defaultHeaderId
      documentFormat=DocumentFormat evenPageFooterId evenPageHeaderId firstPageFooterId
      firstPageHeaderId flipPageOrientation marginBottom=Dimension marginFooter=Dimension
      marginHeader=Dimension marginLeft=Dimension marginRight=Dimension marginTop=Dimension
      pageNumberStart pageSize=Size useCustomHeaderFooterMargins useEvenPageHeaderFooter
      useFirstPageHeaderFooter
    DropdownDefinition: dropdownDefinitionId
      dropdownDefinitionProperties=DropdownDefinitionProperties
    DropdownDefinitionProperties: options=DropdownOption title
    DropdownOption: displayValue optionId textStyle=TextStyle
    DropdownProperties: displayValue dropdownDefinitionId selectedOptionId
    EndOfSegmentLocation: segmentId tabId
    HeadingLink: id tabId
    InsertDateRequest: dateElementProperties=DateElementProperties
      endOfSegmentLocation=EndOfSegmentLocation location=Location
    InsertDropdownRequest: dropdownDefinitionId endOfSegmentLocation=EndOfSegmentLocation
      location=Location selectedOptionId
    InsertInlineImageRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location
      objectSize=Size uri
    InsertPageBreakRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location
    InsertRichLinkRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location
      richLinkProperties=RichLinkProperties
    InsertSectionBreakRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location
      sectionType
    InsertTableColumnRequest: insertRight tableCellLocation=TableCellLocation
    InsertTableRequest: columns endOfSegmentLocation=EndOfSegmentLocation location=Location rows
    InsertTableRowRequest: insertBelow tableCellLocation=TableCellLocation
    InsertTextRequest: endOfSegmentLocation=EndOfSegmentLocation location=Location text
    Link: bookmark=BookmarkLink bookmarkId heading=HeadingLink headingId tabId url
    Location: index segmentId tabId
    MergeTableCellsRequest: tableRange=TableRange
    NamedStyle: namedStyleType paragraphStyle=ParagraphStyle textStyle=TextStyle
    OptionalColor: color=Color
    ParagraphBorder: color=OptionalColor dashStyle padding=Dimension width=Dimension
    ParagraphStyle: alignment avoidWidowAndOrphan borderBetween=ParagraphBorder
      borderBottom=ParagraphBorder borderLeft=ParagraphBorder borderRight=ParagraphBorder
      borderTop=ParagraphBorder direction headingId indentEnd=Dimension
      indentFirstLine=Dimension indentStart=Dimension keepLinesTogether keepWithNext lineSpacing
      namedStyleType pageBreakBefore shading=Shading spaceAbove=Dimension spaceBelow=Dimension
      spacingMode tabStops=TabStop
    PinTableHeaderRowsRequest: pinnedHeaderRowsCount tableStartLocation=Location
    Range: endIndex segmentId startIndex tabId
    ReplaceAllTextRequest: containsText=SubstringMatchCriteria replaceText
      tabsCriteria=TabsCriteria
    ReplaceImageRequest: imageObjectId imageReplaceMethod tabId uri
    ReplaceNamedRangeContentRequest: namedRangeId namedRangeName tabsCriteria=TabsCriteria text
    RgbColor: blue green red
    RichLinkProperties: mimeType title uri
    SectionColumnProperties: paddingEnd=Dimension width=Dimension
    SectionStyle: columnProperties=SectionColumnProperties columnSeparatorStyle contentDirection
      defaultFooterId defaultHeaderId evenPageFooterId evenPageHeaderId firstPageFooterId
      firstPageHeaderId flipPageOrientation marginBottom=Dimension marginFooter=Dimension
      marginHeader=Dimension marginLeft=Dimension marginRight=Dimension marginTop=Dimension
      pageNumberStart sectionType useFirstPageHeaderFooter
    Shading: backgroundColor=OptionalColor
    Size: height=Dimension width=Dimension
    SubstringMatchCriteria: matchCase searchByRegex text
    TabProperties: iconEmoji index nestingLevel parentTabId tabId title
    TabStop: alignment offset=Dimension
    TableCellBorder: color=OptionalColor dashStyle width=Dimension
    TableCellLocation: columnIndex rowIndex tableStartLocation=Location
    TableCellStyle: backgroundColor=OptionalColor borderBottom=TableCellBorder
      borderLeft=TableCellBorder borderRight=TableCellBorder borderTop=TableCellBorder
      columnSpan contentAlignment paddingBottom=Dimension paddingLeft=Dimension
      paddingRight=Dimension paddingTop=Dimension rowSpan
    TableColumnProperties: width=Dimension widthType
    TableRange: columnSpan rowSpan tableCellLocation=TableCellLocation
    TableRowStyle: minRowHeight=Dimension preventOverflow tableHeader
    TabsCriteria: tabIds
    TextStyle: backgroundColor=OptionalColor baselineOffset bold fontSize=Dimension
      foregroundColor=OptionalColor italic link=Link smallCaps strikethrough underline
      weightedFontFamily=WeightedFontFamily
    UnmergeTableCellsRequest: tableRange=TableRange
    UpdateDocumentStyleRequest: documentStyle=DocumentStyle fields tabId
    UpdateDocumentTabPropertiesRequest: fields tabProperties=TabProperties
    UpdateDropdownPropertiesRequest: dropdownId dropdownProperties=DropdownProperties fields
      tabId
    UpdateNamedStyleRequest: fields namedStyle=NamedStyle tabId
    UpdateParagraphStyleRequest: fields paragraphStyle=ParagraphStyle range=Range
    UpdateSectionStyleRequest: fields range=Range sectionStyle=SectionStyle
    UpdateTableCellStyleRequest: fields tableCellStyle=TableCellStyle tableRange=TableRange
      tableStartLocation=Location
    UpdateTableColumnPropertiesRequest: columnIndices fields
      tableColumnProperties=TableColumnProperties tableStartLocation=Location
    UpdateTableRowStyleRequest: fields rowIndices tableRowStyle=TableRowStyle
      tableStartLocation=Location
    UpdateTextStyleRequest: fields range=Range textStyle=TextStyle
    WeightedFontFamily: fontFamily weight
`);

export const googleNames = () => fieldNames(FIELDS);

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);

/** An address that is no text would be missing from the line the person approving it reads. */
const whyNotHeld = (type: string, field: string, held: Json) =>
  (field === "uri" || field === "url") && !isText(held)
    ? `${field} in Google's ${type} is an address as text`
    : undefined;

/** Why a request is not taken; undefined when it is. */
export const whyNotRequest = (request: Json) =>
  whyNotTaken(FIELDS, "Request", request, whyNotHeld);

/** Holds a call of Google's requests to what it says it resets. */
export const saysResets = resetsSaid(FIELDS);
/** Each field that requests reset, with how many of them do. */
export const resetBy = (requests: Parameters<typeof resetIn>[1]) =>
  resetIn(FIELDS, requests);

/** One of Google's objects as the function's input, such as a style, its fields held to Google's. */
export const googleObject = (type: string) =>
  Schema.Record(Schema.String, Schema.Json).check(
    Schema.makeFilter(
      (given) => whyNotTaken(FIELDS, type, given, whyNotHeld) ?? true
    )
  );
