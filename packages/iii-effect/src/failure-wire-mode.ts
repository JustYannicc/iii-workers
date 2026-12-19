// Failure format is selected once when a worker starts. Tests can override the environment
// setting for a layer without changing a process-wide environment variable.
export type FailureWireMode = "legacy" | "redacted";

const ENVIRONMENT_KEY = "III_EFFECT_FAILURE_WIRE_MODE";
let testMode: FailureWireMode | undefined;

const configuredMode = (): FailureWireMode => {
  const value = process.env[ENVIRONMENT_KEY];
  if (value === undefined || value === "legacy") {
    return "legacy";
  }
  if (value === "redacted") {
    return "redacted";
  }
  throw new Error(`${ENVIRONMENT_KEY} must be "legacy" or "redacted"`);
};

/** Mode to capture when a worker starts serving. */
export const failureWireModeAtStart = (): FailureWireMode =>
  testMode ?? configuredMode();

/** Used only by direct wire tests; production serving passes its captured mode explicitly. */
export const currentFailureWireMode = (): FailureWireMode =>
  failureWireModeAtStart();

/** Internal test switch; this module is not part of iii-effect's public exports. */
export const setFailureWireModeForTests = (
  next: FailureWireMode
): (() => void) => {
  const previous = testMode;
  testMode = next;
  return () => {
    testMode = previous;
  };
};
