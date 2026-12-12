/** The bytes held no Apple Health export: no XML with a `HealthData` root. */
export class NotAnExportError extends Error {
  override readonly name = "NotAnExportError";
}
