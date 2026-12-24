// The fields of the requests google-slides::presentations::batch-update takes, at any depth: Google's
// discovery document of 17 December 2026 without what only its answers have.
// https://slides.googleapis.com/$discovery/rest?version=v1
import { fieldTable } from "google-suite/fields";

export const FIELDS = fieldTable(`
    Request: createImage=CreateImageRequest createLine=CreateLineRequest
      createParagraphBullets=CreateParagraphBulletsRequest createShape=CreateShapeRequest
      createSlide=CreateSlideRequest createTable=CreateTableRequest
      createVideo=CreateVideoRequest deleteObject=DeleteObjectRequest
      deleteParagraphBullets=DeleteParagraphBulletsRequest
      deleteTableColumn=DeleteTableColumnRequest deleteTableRow=DeleteTableRowRequest
      deleteText=DeleteTextRequest duplicateObject=DuplicateObjectRequest
      groupObjects=GroupObjectsRequest insertTableColumns=InsertTableColumnsRequest
      insertTableRows=InsertTableRowsRequest insertText=InsertTextRequest
      mergeTableCells=MergeTableCellsRequest
      replaceAllShapesWithImage=ReplaceAllShapesWithImageRequest
      replaceAllText=ReplaceAllTextRequest replaceImage=ReplaceImageRequest
      rerouteLine=RerouteLineRequest ungroupObjects=UngroupObjectsRequest
      unmergeTableCells=UnmergeTableCellsRequest
      updateImageProperties=UpdateImagePropertiesRequest
      updateLineCategory=UpdateLineCategoryRequest
      updateLineProperties=UpdateLinePropertiesRequest
      updatePageElementAltText=UpdatePageElementAltTextRequest
      updatePageElementTransform=UpdatePageElementTransformRequest
      updatePageElementsZOrder=UpdatePageElementsZOrderRequest
      updatePageProperties=UpdatePagePropertiesRequest
      updateParagraphStyle=UpdateParagraphStyleRequest
      updateShapeProperties=UpdateShapePropertiesRequest
      updateSlideProperties=UpdateSlidePropertiesRequest
      updateSlidesPosition=UpdateSlidesPositionRequest
      updateTableBorderProperties=UpdateTableBorderPropertiesRequest
      updateTableCellProperties=UpdateTableCellPropertiesRequest
      updateTableColumnProperties=UpdateTableColumnPropertiesRequest
      updateTableRowProperties=UpdateTableRowPropertiesRequest
      updateTextStyle=UpdateTextStyleRequest updateVideoProperties=UpdateVideoPropertiesRequest
    AffineTransform: scaleX scaleY shearX shearY translateX translateY unit
    Autofit: autofitType fontScale lineSpacingReduction
    ColorScheme: colors=ThemeColorPair
    CreateImageRequest: elementProperties=PageElementProperties objectId url
    CreateLineRequest: category elementProperties=PageElementProperties lineCategory objectId
    CreateParagraphBulletsRequest: bulletPreset cellLocation=TableCellLocation objectId
      textRange=Range
    CreateShapeRequest: elementProperties=PageElementProperties objectId shapeType
    CreateSlideRequest: insertionIndex objectId placeholderIdMappings=LayoutPlaceholderIdMapping
      slideLayoutReference=LayoutReference
    CreateTableRequest: columns elementProperties=PageElementProperties objectId rows
    CreateVideoRequest: elementProperties=PageElementProperties id objectId source
    DeleteObjectRequest: objectId
    DeleteParagraphBulletsRequest: cellLocation=TableCellLocation objectId textRange=Range
    DeleteTableColumnRequest: cellLocation=TableCellLocation tableObjectId
    DeleteTableRowRequest: cellLocation=TableCellLocation tableObjectId
    DeleteTextRequest: cellLocation=TableCellLocation objectId textRange=Range
    Dimension: magnitude unit
    DuplicateObjectRequest: objectId objectIds=*
    GroupObjectsRequest: childrenObjectIds groupObjectId
    ImageProperties: link=Link outline=Outline
    InsertTableColumnsRequest: cellLocation=TableCellLocation insertRight number tableObjectId
    InsertTableRowsRequest: cellLocation=TableCellLocation insertBelow number tableObjectId
    InsertTextRequest: cellLocation=TableCellLocation insertionIndex objectId text
    LayoutPlaceholderIdMapping: layoutPlaceholder=Placeholder layoutPlaceholderObjectId objectId
    LayoutReference: layoutId predefinedLayout
    LineConnection: connectedObjectId connectionSiteIndex
    LineFill: solidFill=SolidFill
    LineProperties: dashStyle endArrow endConnection=LineConnection lineFill=LineFill link=Link
      startArrow startConnection=LineConnection weight=Dimension
    Link: pageObjectId relativeLink slideIndex url
    MergeTableCellsRequest: objectId tableRange=TableRange
    OpaqueColor: rgbColor=RgbColor themeColor
    OptionalColor: opaqueColor=OpaqueColor
    Outline: dashStyle outlineFill=OutlineFill propertyState weight=Dimension
    OutlineFill: solidFill=SolidFill
    PageBackgroundFill: propertyState solidFill=SolidFill
      stretchedPictureFill=StretchedPictureFill
    PageElementProperties: pageObjectId size=Size transform=AffineTransform
    PageProperties: colorScheme=ColorScheme pageBackgroundFill=PageBackgroundFill
    ParagraphStyle: alignment direction indentEnd=Dimension indentFirstLine=Dimension
      indentStart=Dimension lineSpacing spaceAbove=Dimension spaceBelow=Dimension spacingMode
    Placeholder: index parentObjectId type
    Range: endIndex startIndex type
    ReplaceAllShapesWithImageRequest: containsText=SubstringMatchCriteria imageReplaceMethod
      imageUrl pageObjectIds replaceMethod
    ReplaceAllTextRequest: containsText=SubstringMatchCriteria pageObjectIds replaceText
    ReplaceImageRequest: imageObjectId imageReplaceMethod url
    RerouteLineRequest: objectId
    RgbColor: blue green red
    ShapeBackgroundFill: propertyState solidFill=SolidFill
    ShapeProperties: autofit=Autofit contentAlignment link=Link outline=Outline
      shapeBackgroundFill=ShapeBackgroundFill
    Size: height=Dimension width=Dimension
    SlideProperties: isSkipped
    SolidFill: alpha color=OpaqueColor
    StretchedPictureFill: contentUrl size=Size
    SubstringMatchCriteria: matchCase searchByRegex text
    TableBorderFill: solidFill=SolidFill
    TableBorderProperties: dashStyle tableBorderFill=TableBorderFill weight=Dimension
    TableCellBackgroundFill: propertyState solidFill=SolidFill
    TableCellLocation: columnIndex rowIndex
    TableCellProperties: contentAlignment tableCellBackgroundFill=TableCellBackgroundFill
    TableColumnProperties: columnWidth=Dimension
    TableRange: columnSpan location=TableCellLocation rowSpan
    TableRowProperties: minRowHeight=Dimension
    TextStyle: backgroundColor=OptionalColor baselineOffset bold fontFamily fontSize=Dimension
      foregroundColor=OptionalColor italic link=Link smallCaps strikethrough underline
      weightedFontFamily=WeightedFontFamily
    ThemeColorPair: color=RgbColor type
    UngroupObjectsRequest: objectIds
    UnmergeTableCellsRequest: objectId tableRange=TableRange
    UpdateImagePropertiesRequest: fields imageProperties=ImageProperties objectId
    UpdateLineCategoryRequest: lineCategory objectId
    UpdateLinePropertiesRequest: fields lineProperties=LineProperties objectId
    UpdatePageElementAltTextRequest: description objectId title
    UpdatePageElementTransformRequest: applyMode objectId transform=AffineTransform
    UpdatePageElementsZOrderRequest: operation pageElementObjectIds
    UpdatePagePropertiesRequest: fields objectId pageProperties=PageProperties
    UpdateParagraphStyleRequest: cellLocation=TableCellLocation fields objectId
      style=ParagraphStyle textRange=Range
    UpdateShapePropertiesRequest: fields objectId shapeProperties=ShapeProperties
    UpdateSlidePropertiesRequest: fields objectId slideProperties=SlideProperties
    UpdateSlidesPositionRequest: insertionIndex slideObjectIds
    UpdateTableBorderPropertiesRequest: borderPosition fields objectId
      tableBorderProperties=TableBorderProperties tableRange=TableRange
    UpdateTableCellPropertiesRequest: fields objectId tableCellProperties=TableCellProperties
      tableRange=TableRange
    UpdateTableColumnPropertiesRequest: columnIndices fields objectId
      tableColumnProperties=TableColumnProperties
    UpdateTableRowPropertiesRequest: fields objectId rowIndices
      tableRowProperties=TableRowProperties
    UpdateTextStyleRequest: cellLocation=TableCellLocation fields objectId style=TextStyle
      textRange=Range
    UpdateVideoPropertiesRequest: fields objectId videoProperties=VideoProperties
    VideoProperties: autoPlay end mute outline=Outline start
    WeightedFontFamily: fontFamily weight
`);
