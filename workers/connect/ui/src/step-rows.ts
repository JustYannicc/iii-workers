// The services whose own worker signs them in, as the page last read them.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue } from "iii-effect-ui/react";
import { useMemo } from "react";

import { rowsSettle, stepRows } from "./steps-state.ts";
import type { StepRow } from "./steps.ts";

/** The rows as last read, and why the last read failed. */
export const useStepRows = (): {
  readonly rows: readonly StepRow[];
  readonly error: string | null;
} => {
  const result = useAtomValue(stepRows);
  useAtomValue(rowsSettle);
  const rows = Option.getOrUndefined(AsyncResult.value(result))?.services;
  const error = AsyncResult.isFailure(result)
    ? "Couldn't read the services that sign in on this machine."
    : null;
  return useMemo(() => ({ error, rows: rows ?? [] }), [error, rows]);
};
