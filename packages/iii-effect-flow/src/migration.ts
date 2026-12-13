// The declaration's `migrate` threw on a stored record: a bug in it, so the record is marked broken
// and left until a fixed declaration can read it.
export class MigrationFailedError extends Error {
  override readonly name = "MigrationFailedError";
}
