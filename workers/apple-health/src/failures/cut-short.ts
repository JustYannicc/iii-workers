/** The export's XML ends before its root closes: the file was cut short. */
export class ExportCutShortError extends Error {
  override readonly name = "ExportCutShortError";
  constructor() {
    super(
      "The export ends before its last record: the file was cut short, as by an upload or a copy that stopped. Batches handed in before the cut stay; make or copy the export again and import it whole, which is safe since records keep their keys."
    );
  }
}
