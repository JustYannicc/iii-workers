// The transition build keeps callees on the old envelope. The follow-up that enables redacted
// failures changes only this default; tests can switch the mode to exercise both wire forms.
export type FailureWireMode = "legacy" | "redacted";

let mode: FailureWireMode = "legacy";

export const currentFailureWireMode = (): FailureWireMode => mode;

/** Internal test switch; this module is not part of iii-effect's public exports. */
export const setFailureWireModeForTests = (
  next: FailureWireMode
): (() => void) => {
  const previous = mode;
  mode = next;
  return () => {
    mode = previous;
  };
};
