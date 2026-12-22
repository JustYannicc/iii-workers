import type {
  ManagedStartupCode,
  ManagedStartupReporter,
} from "gateway/managed";

import { writerFaultExit } from "./watchdog.ts";

export interface StartupRefusal {
  readonly report: ManagedStartupReporter;
  readonly exitCode: () => ManagedStartupCode | undefined;
}

export const startupRefusal = (): StartupRefusal => {
  let first: ManagedStartupCode | undefined;
  return {
    report: (code) => {
      first ??= code;
    },
    exitCode: () => first,
  };
};

// runMain finishes finalizers before exit. Leave planned stops and forced
// deadlines alone. Only a positively identified refusal replaces status 1.
export const installStartupExit = (faulted: () => boolean) => {
  const refusal = startupRefusal();
  process.once("exit", (code) => {
    if ((code === 0 || code === 1) && faulted()) {
      process.exitCode = writerFaultExit;
      return;
    }
    const group = refusal.exitCode();
    if (code === 1 && group !== undefined) {
      process.exitCode = group;
    }
  });
  return refusal;
};
