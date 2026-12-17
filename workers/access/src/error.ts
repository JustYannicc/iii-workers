export class DeniedError extends Error {
  readonly _tag = "DeniedError";
  readonly status: number;
  readonly code: string;
  constructor(status = 401, code = "access_denied") {
    super("Access refused");
    this.name = "DeniedError";
    this.status = status;
    this.code = code;
  }
}
export const requireValue = <T>(
  value: T | null | undefined,
  status = 400,
  code = "invalid_request"
): T => {
  if (value === undefined || value === null) {
    throw new DeniedError(status, code);
  }
  return value;
};
