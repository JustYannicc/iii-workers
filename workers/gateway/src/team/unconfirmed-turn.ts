import type { Refusal } from "./transport.ts";

/** The turn ended without a result. It may have run, and may be charged. */
export class UnconfirmedTurnError extends Error {
  override readonly name = "UnconfirmedTurnError";
}

// Every other refusal comes before anything left, or from a provider that
// turned the request down. Neither is charged.
const mayHaveRun = (reply: Refusal | undefined) =>
  reply === undefined || reply.code === "upstream_failed";

/** Runs a last check on a settled turn. Its failure must not hide that the turn ran. */
export const confirmed = async (
  reply: Refusal | undefined,
  last: () => Promise<void>
) => {
  try {
    await last();
  } catch (error) {
    throw mayHaveRun(reply) ? new UnconfirmedTurnError() : error;
  }
};
