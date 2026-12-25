// The fields of the requests google-sheets::spreadsheets::batch-update takes, at any depth: Google's
// discovery document of 16 December 2026 without what only its answers have, smart chips, connected
// databases and the setting that lets formulas reach outside.
// https://sheets.googleapis.com/$discovery/rest?version=v4
import { fieldTable } from "google-suite/fields";

export const FIELDS = fieldTable(`
    Request: addBanding=AddBandingRequest addChart=AddChartRequest
      addConditionalFormatRule=AddConditionalFormatRuleRequest
      addDimensionGroup=AddDimensionGroupRequest addFilterView=AddFilterViewRequest
      addNamedRange=AddNamedRangeRequest addSheet=AddSheetRequest addSlicer=AddSlicerRequest
      addTable=AddTableRequest appendCells=AppendCellsRequest
      appendDimension=AppendDimensionRequest autoResizeDimensions=AutoResizeDimensionsRequest
      clearBasicFilter=ClearBasicFilterRequest copyPaste=CopyPasteRequest
      createDeveloperMetadata=CreateDeveloperMetadataRequest cutPaste=CutPasteRequest
      deleteBanding=DeleteBandingRequest
      deleteConditionalFormatRule=DeleteConditionalFormatRuleRequest
      deleteDeveloperMetadata=DeleteDeveloperMetadataRequest
      deleteDimension=DeleteDimensionRequest deleteDimensionGroup=DeleteDimensionGroupRequest
      deleteDuplicates=DeleteDuplicatesRequest deleteEmbeddedObject=DeleteEmbeddedObjectRequest
      deleteFilterView=DeleteFilterViewRequest deleteNamedRange=DeleteNamedRangeRequest
      deleteRange=DeleteRangeRequest deleteSheet=DeleteSheetRequest
      deleteTable=DeleteTableRequest duplicateFilterView=DuplicateFilterViewRequest
      duplicateSheet=DuplicateSheetRequest insertDimension=InsertDimensionRequest
      insertRange=InsertRangeRequest mergeCells=MergeCellsRequest
      moveDimension=MoveDimensionRequest randomizeRange=RandomizeRangeRequest
      repeatCell=RepeatCellRequest setBasicFilter=SetBasicFilterRequest
      setDataValidation=SetDataValidationRequest sortRange=SortRangeRequest
      trimWhitespace=TrimWhitespaceRequest unmergeCells=UnmergeCellsRequest
      updateBanding=UpdateBandingRequest updateBorders=UpdateBordersRequest
      updateCells=UpdateCellsRequest updateChartSpec=UpdateChartSpecRequest
      updateConditionalFormatRule=UpdateConditionalFormatRuleRequest
      updateDeveloperMetadata=UpdateDeveloperMetadataRequest
      updateDimensionGroup=UpdateDimensionGroupRequest
      updateDimensionProperties=UpdateDimensionPropertiesRequest
      updateEmbeddedObjectBorder=UpdateEmbeddedObjectBorderRequest
      updateEmbeddedObjectPosition=UpdateEmbeddedObjectPositionRequest
      updateFilterView=UpdateFilterViewRequest updateNamedRange=UpdateNamedRangeRequest
      updateSheetProperties=UpdateSheetPropertiesRequest
      updateSlicerSpec=UpdateSlicerSpecRequest
      updateSpreadsheetProperties=UpdateSpreadsheetPropertiesRequest
      updateTable=UpdateTableRequest
    AddBandingRequest: bandedRange=BandedRange
    AddChartRequest: chart=EmbeddedChart
    AddConditionalFormatRuleRequest: index rule=ConditionalFormatRule
    AddDimensionGroupRequest: range=DimensionRange
    AddFilterViewRequest: filter=FilterView
    AddNamedRangeRequest: namedRange=NamedRange
    AddSheetRequest: properties=SheetProperties
    AddSlicerRequest: slicer=Slicer
    AddTableRequest: table=Table
    AppendCellsRequest: fields rows=RowData sheetId tableId
    AppendDimensionRequest: dimension length sheetId
    AutoResizeDimensionsRequest: dimensions=DimensionRange
    BandedRange: bandedRangeId columnProperties=BandingProperties range=GridRange
      rowProperties=BandingProperties
    BandingProperties: firstBandColor=Color firstBandColorStyle=ColorStyle footerColor=Color
      footerColorStyle=ColorStyle headerColor=Color headerColorStyle=ColorStyle
      secondBandColor=Color secondBandColorStyle=ColorStyle
    BaselineValueFormat: comparisonType description negativeColor=Color
      negativeColorStyle=ColorStyle position=TextPosition positiveColor=Color
      positiveColorStyle=ColorStyle textFormat=TextFormat
    BasicChartAxis: format=TextFormat position title titleTextPosition=TextPosition
      viewWindowOptions=ChartAxisViewWindowOptions
    BasicChartDomain: domain=ChartData reversed
    BasicChartSeries: color=Color colorStyle=ColorStyle dataLabel=DataLabel lineStyle=LineStyle
      pointStyle=PointStyle series=ChartData styleOverrides=BasicSeriesDataPointStyleOverride
      targetAxis type
    BasicChartSpec: axis=BasicChartAxis chartType compareMode domains=BasicChartDomain
      headerCount interpolateNulls legendPosition lineSmoothing series=BasicChartSeries
      stackedType threeDimensional totalDataLabel=DataLabel
    BasicFilter: criteria=*FilterCriteria filterSpecs=FilterSpec range=GridRange
      sortSpecs=SortSpec tableId
    BasicSeriesDataPointStyleOverride: color=Color colorStyle=ColorStyle index
      pointStyle=PointStyle
    BooleanCondition: allowMultipleSelections type values=ConditionValue
    BooleanRule: condition=BooleanCondition format=CellFormat
    Border: color=Color colorStyle=ColorStyle style width
    Borders: bottom=Border left=Border right=Border top=Border
    BubbleChartSpec: bubbleBorderColor=Color bubbleBorderColorStyle=ColorStyle
      bubbleLabels=ChartData bubbleMaxRadiusSize bubbleMinRadiusSize bubbleOpacity
      bubbleSizes=ChartData bubbleTextStyle=TextFormat domain=ChartData groupIds=ChartData
      legendPosition series=ChartData
    CandlestickChartSpec: data=CandlestickData domain=CandlestickDomain
    CandlestickData: closeSeries=CandlestickSeries highSeries=CandlestickSeries
      lowSeries=CandlestickSeries openSeries=CandlestickSeries
    CandlestickDomain: data=ChartData reversed
    CandlestickSeries: data=ChartData
    CellData: dataValidation=DataValidationRule note pivotTable=PivotTable
      textFormatRuns=TextFormatRun userEnteredFormat=CellFormat userEnteredValue=ExtendedValue
    CellFormat: backgroundColor=Color backgroundColorStyle=ColorStyle borders=Borders
      horizontalAlignment hyperlinkDisplayType numberFormat=NumberFormat padding=Padding
      textDirection textFormat=TextFormat textRotation=TextRotation verticalAlignment
      wrapStrategy
    ChartAxisViewWindowOptions: viewWindowMax viewWindowMin viewWindowMode
    ChartCustomNumberFormatOptions: prefix suffix
    ChartData: aggregateType groupRule=ChartGroupRule sourceRange=ChartSourceRange
    ChartDateTimeRule: type
    ChartGroupRule: dateTimeRule=ChartDateTimeRule histogramRule=ChartHistogramRule
    ChartHistogramRule: intervalSize maxValue minValue
    ChartSourceRange: sources=GridRange
    ChartSpec: altText backgroundColor=Color backgroundColorStyle=ColorStyle
      basicChart=BasicChartSpec bubbleChart=BubbleChartSpec
      candlestickChart=CandlestickChartSpec filterSpecs=FilterSpec fontName
      hiddenDimensionStrategy histogramChart=HistogramChartSpec maximized orgChart=OrgChartSpec
      pieChart=PieChartSpec scorecardChart=ScorecardChartSpec sortSpecs=SortSpec subtitle
      subtitleTextFormat=TextFormat subtitleTextPosition=TextPosition title
      titleTextFormat=TextFormat titleTextPosition=TextPosition treemapChart=TreemapChartSpec
      waterfallChart=WaterfallChartSpec
    ClearBasicFilterRequest: sheetId
    Color: alpha blue green red
    ColorStyle: rgbColor=Color themeColor
    ConditionValue: dropdownStyle=DropdownStyle relativeDate userEnteredValue
    ConditionalFormatRule: booleanRule=BooleanRule gradientRule=GradientRule ranges=GridRange
    CopyPasteRequest: destination=GridRange pasteOrientation pasteType source=GridRange
    CreateDeveloperMetadataRequest: developerMetadata=DeveloperMetadata
    CutPasteRequest: destination=GridCoordinate pasteType source=GridRange
    DataFilter: a1Range developerMetadataLookup=DeveloperMetadataLookup gridRange=GridRange
    DataLabel: customLabelData=ChartData placement textFormat=TextFormat type
    DataValidationRule: condition=BooleanCondition customUiMode inputMessage showCustomUi strict
    DateTimeRule: type
    DeleteBandingRequest: bandedRangeId
    DeleteConditionalFormatRuleRequest: index sheetId
    DeleteDeveloperMetadataRequest: dataFilter=DataFilter
    DeleteDimensionGroupRequest: range=DimensionRange
    DeleteDimensionRequest: range=DimensionRange
    DeleteDuplicatesRequest: comparisonColumns=DimensionRange range=GridRange
    DeleteEmbeddedObjectRequest: objectId
    DeleteFilterViewRequest: filterId
    DeleteNamedRangeRequest: namedRangeId
    DeleteRangeRequest: range=GridRange shiftDimension
    DeleteSheetRequest: sheetId
    DeleteTableRequest: tableId
    DeveloperMetadata: location=DeveloperMetadataLocation metadataId metadataKey metadataValue
      visibility
    DeveloperMetadataLocation: dimensionRange=DimensionRange locationType sheetId spreadsheet
    DeveloperMetadataLookup: locationMatchingStrategy locationType metadataId metadataKey
      metadataLocation=DeveloperMetadataLocation metadataValue visibility
    DimensionGroup: collapsed depth range=DimensionRange
    DimensionProperties: developerMetadata=DeveloperMetadata hiddenByFilter hiddenByUser
      pixelSize
    DimensionRange: dimension endIndex sheetId startIndex
    DropdownStyle: backgroundColorStyle=ColorStyle foregroundColorStyle=ColorStyle
    DuplicateFilterViewRequest: filterId
    DuplicateSheetRequest: insertSheetIndex newSheetId newSheetName sourceSheetId
    EmbeddedChart: border=EmbeddedObjectBorder chartId position=EmbeddedObjectPosition
      spec=ChartSpec
    EmbeddedObjectBorder: color=Color colorStyle=ColorStyle
    EmbeddedObjectPosition: newSheet overlayPosition=OverlayPosition sheetId
    ErrorValue: message type
    ExtendedValue: boolValue errorValue=ErrorValue formulaValue numberValue stringValue
    FilterCriteria: condition=BooleanCondition hiddenValues visibleBackgroundColor=Color
      visibleBackgroundColorStyle=ColorStyle visibleForegroundColor=Color
      visibleForegroundColorStyle=ColorStyle
    FilterSpec: columnIndex filterCriteria=FilterCriteria
    FilterView: criteria=*FilterCriteria filterSpecs=FilterSpec filterViewId namedRangeId
      range=GridRange sortSpecs=SortSpec tableId title
    GradientRule: maxpoint=InterpolationPoint midpoint=InterpolationPoint
      minpoint=InterpolationPoint
    GridCoordinate: columnIndex rowIndex sheetId
    GridProperties: columnCount columnGroupControlAfter frozenColumnCount frozenRowCount
      hideGridlines rowCount rowGroupControlAfter
    GridRange: endColumnIndex endRowIndex sheetId startColumnIndex startRowIndex
    HistogramChartSpec: bucketSize legendPosition outlierPercentile series=HistogramSeries
      showItemDividers
    HistogramRule: end interval start
    HistogramSeries: barColor=Color barColorStyle=ColorStyle data=ChartData
    InsertDimensionRequest: inheritFromBefore range=DimensionRange
    InsertRangeRequest: range=GridRange shiftDimension
    InterpolationPoint: color=Color colorStyle=ColorStyle type value
    IterativeCalculationSettings: convergenceThreshold maxIterations
    KeyValueFormat: position=TextPosition textFormat=TextFormat
    LineStyle: type width
    Link: uri
    ManualRule: groups=ManualRuleGroup
    ManualRuleGroup: groupName=ExtendedValue items=ExtendedValue
    MergeCellsRequest: mergeType range=GridRange
    MoveDimensionRequest: destinationIndex source=DimensionRange
    NamedRange: name namedRangeId range=GridRange
    NumberFormat: pattern type
    OrgChartSpec: labels=ChartData nodeColor=Color nodeColorStyle=ColorStyle nodeSize
      parentLabels=ChartData selectedNodeColor=Color selectedNodeColorStyle=ColorStyle
      tooltips=ChartData
    OverlayPosition: anchorCell=GridCoordinate heightPixels offsetXPixels offsetYPixels
      widthPixels
    Padding: bottom left right top
    PieChartSpec: domain=ChartData legendPosition pieHole series=ChartData threeDimensional
    PivotFilterCriteria: condition=BooleanCondition visibleByDefault visibleValues
    PivotFilterSpec: columnOffsetIndex filterCriteria=PivotFilterCriteria
    PivotGroup: groupLimit=PivotGroupLimit groupRule=PivotGroupRule label repeatHeadings
      showTotals sortOrder sourceColumnOffset valueBucket=PivotGroupSortValueBucket
      valueMetadata=PivotGroupValueMetadata
    PivotGroupLimit: applyOrder countLimit
    PivotGroupRule: dateTimeRule=DateTimeRule histogramRule=HistogramRule manualRule=ManualRule
    PivotGroupSortValueBucket: buckets=ExtendedValue valuesIndex
    PivotGroupValueMetadata: collapsed value=ExtendedValue
    PivotTable: columns=PivotGroup criteria=*PivotFilterCriteria filterSpecs=PivotFilterSpec
      rows=PivotGroup source=GridRange valueLayout values=PivotValue
    PivotValue: calculatedDisplayType formula name sourceColumnOffset summarizeFunction
    PointStyle: shape size
    RandomizeRangeRequest: range=GridRange
    RepeatCellRequest: cell=CellData fields range=GridRange
    RowData: values=CellData
    ScorecardChartSpec: aggregateType baselineValueData=ChartData
      baselineValueFormat=BaselineValueFormat customFormatOptions=ChartCustomNumberFormatOptions
      keyValueData=ChartData keyValueFormat=KeyValueFormat numberFormatSource scaleFactor
    SetBasicFilterRequest: filter=BasicFilter
    SetDataValidationRequest: filteredRowsIncluded range=GridRange rule=DataValidationRule
    SheetProperties: gridProperties=GridProperties hidden index rightToLeft sheetId sheetType
      tabColor=Color tabColorStyle=ColorStyle title
    Slicer: position=EmbeddedObjectPosition slicerId spec=SlicerSpec
    SlicerSpec: applyToPivotTables backgroundColor=Color backgroundColorStyle=ColorStyle
      columnIndex dataRange=GridRange filterCriteria=FilterCriteria horizontalAlignment
      textFormat=TextFormat title
    SortRangeRequest: range=GridRange sortSpecs=SortSpec
    SortSpec: backgroundColor=Color backgroundColorStyle=ColorStyle dimensionIndex
      foregroundColor=Color foregroundColorStyle=ColorStyle sortOrder
    SpreadsheetProperties: autoRecalc defaultFormat=CellFormat
      iterativeCalculationSettings=IterativeCalculationSettings locale
      spreadsheetTheme=SpreadsheetTheme timeZone title
    SpreadsheetTheme: primaryFontFamily themeColors=ThemeColorPair
    Table: columnProperties=TableColumnProperties name range=GridRange
      rowsProperties=TableRowsProperties tableId
    TableColumnDataValidationRule: condition=BooleanCondition
    TableColumnProperties: columnIndex columnName columnType
      dataValidationRule=TableColumnDataValidationRule
    TableRowsProperties: firstBandColorStyle=ColorStyle footerColorStyle=ColorStyle
      headerColorStyle=ColorStyle secondBandColorStyle=ColorStyle
    TextFormat: bold fontFamily fontSize foregroundColor=Color foregroundColorStyle=ColorStyle
      italic link=Link strikethrough underline
    TextFormatRun: format=TextFormat startIndex
    TextPosition: horizontalAlignment
    TextRotation: angle vertical
    ThemeColorPair: color=ColorStyle colorType
    TreemapChartColorScale: maxValueColor=Color maxValueColorStyle=ColorStyle
      midValueColor=Color midValueColorStyle=ColorStyle minValueColor=Color
      minValueColorStyle=ColorStyle noDataColor=Color noDataColorStyle=ColorStyle
    TreemapChartSpec: colorData=ChartData colorScale=TreemapChartColorScale headerColor=Color
      headerColorStyle=ColorStyle hideTooltips hintedLevels labels=ChartData levels maxValue
      minValue parentLabels=ChartData sizeData=ChartData textFormat=TextFormat
    TrimWhitespaceRequest: range=GridRange
    UnmergeCellsRequest: range=GridRange
    UpdateBandingRequest: bandedRange=BandedRange fields
    UpdateBordersRequest: bottom=Border innerHorizontal=Border innerVertical=Border left=Border
      range=GridRange right=Border top=Border
    UpdateCellsRequest: fields range=GridRange rows=RowData start=GridCoordinate
    UpdateChartSpecRequest: chartId spec=ChartSpec
    UpdateConditionalFormatRuleRequest: index newIndex rule=ConditionalFormatRule sheetId
    UpdateDeveloperMetadataRequest: dataFilters=DataFilter developerMetadata=DeveloperMetadata
      fields
    UpdateDimensionGroupRequest: dimensionGroup=DimensionGroup fields
    UpdateDimensionPropertiesRequest: fields properties=DimensionProperties range=DimensionRange
    UpdateEmbeddedObjectBorderRequest: border=EmbeddedObjectBorder fields objectId
    UpdateEmbeddedObjectPositionRequest: fields newPosition=EmbeddedObjectPosition objectId
    UpdateFilterViewRequest: fields filter=FilterView
    UpdateNamedRangeRequest: fields namedRange=NamedRange
    UpdateSheetPropertiesRequest: fields properties=SheetProperties
    UpdateSlicerSpecRequest: fields slicerId spec=SlicerSpec
    UpdateSpreadsheetPropertiesRequest: fields properties=SpreadsheetProperties
    UpdateTableRequest: fields table=Table
    WaterfallChartColumnStyle: color=Color colorStyle=ColorStyle label
    WaterfallChartCustomSubtotal: dataIsSubtotal label subtotalIndex
    WaterfallChartDomain: data=ChartData reversed
    WaterfallChartSeries: customSubtotals=WaterfallChartCustomSubtotal data=ChartData
      dataLabel=DataLabel hideTrailingSubtotal negativeColumnsStyle=WaterfallChartColumnStyle
      positiveColumnsStyle=WaterfallChartColumnStyle
      subtotalColumnsStyle=WaterfallChartColumnStyle
    WaterfallChartSpec: connectorLineStyle=LineStyle domain=WaterfallChartDomain
      firstValueIsTotal hideConnectorLines series=WaterfallChartSeries stackedType
      totalDataLabel=DataLabel
`);
