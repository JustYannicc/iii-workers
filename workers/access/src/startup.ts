import { Cause } from "effect";

const codes = {
  configuration: 100,
  database: 101,
  lease: 102,
  directory: 103,
  apiBusy: 104,
  scimBusy: 105,
  listen: 106,
} as const;

export class StartupRefusalError extends Error {
  readonly exitCode: number;

  constructor(reason: keyof typeof codes) {
    super("Access startup refused");
    this.name = "StartupRefusalError";
    this.exitCode = codes[reason];
  }
}

export const bindRefusal =
  (directory: boolean) =>
  ({ cause: error }: Cause.UnknownError) => {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "EADDRINUSE"
    ) {
      return new StartupRefusalError(directory ? "scimBusy" : "apiBusy");
    }
    return new StartupRefusalError("listen");
  };

// Like the writer, let runMain finish cleanup and preserve forced stops.
export const reportStartup = (cause: Cause.Cause<unknown>) => {
  const [only] = cause.reasons;
  if (
    process.env.ACCESS_MANAGED_EXITS !== "1" ||
    cause.reasons.length !== 1 ||
    !only ||
    !Cause.isFailReason(only) ||
    !(only.error instanceof StartupRefusalError)
  ) {
    return;
  }
  const { exitCode } = only.error;
  process.once("exit", (code) => {
    if (code === 1) {
      process.exitCode = exitCode;
    }
  });
};
