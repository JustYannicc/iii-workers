import type { IncomingMessage } from "node:http";

import { bodyLimit } from "./request-body.ts";

/** As long as a refusal waits for its request. Four megabytes take that long at
 * about one megabit a second. */
const takeInMs = 30_000;

/**
 * Lets the content of a request in without keeping any of it, before a refusal
 * that needs none of it. Closing on an upload can hide the answer behind a
 * reset, and the Gateway then has to call the outcome unknown. False if there
 * was too much, if it took too long or if the caller left: then nobody waits
 * any longer, and an answer may not arrive.
 */
export const takeIn = async (
  req: IncomingMessage,
  { bytes = bodyLimit, ms = takeInMs } = {}
): Promise<boolean> => {
  if (req.readableEnded) {
    return true;
  }
  if (req.destroyed || Number(req.headers["content-length"] ?? 0) > bytes) {
    return false;
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  let seen = 0;
  const count = (chunk: Buffer) => {
    seen += chunk.length;
    if (seen > bytes) {
      resolve(false);
    }
  };
  const arrived = () => {
    resolve(true);
  };
  const left = () => {
    resolve(false);
  };
  const timer = setTimeout(left, ms);
  req.on("data", count).once("end", arrived);
  req.once("close", left).once("error", left);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    req.off("data", count).off("end", arrived).off("close", left);
    req.pause();
  }
};
