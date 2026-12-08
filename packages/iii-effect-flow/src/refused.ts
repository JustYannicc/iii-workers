// A move the declaration does not allow, or a patch the data cannot take: a bug in the stage's
// code, so the record gives up at once instead of trying again.
export class MoveRefusedError extends Error {
  override readonly name = "MoveRefusedError";
}
