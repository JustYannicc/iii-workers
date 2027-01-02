import type { IncomingMessage } from "node:http";

export const bodyLimit = 8 * 1024 * 1024;

// A request that needs validation before relay must fit in memory.
export const readBodyBytes = async (
  req: IncomingMessage,
  limit = bodyLimit
) => {
  if (Number(req.headers["content-length"] ?? 0) > limit) {
    return;
  }
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      return;
    }
    bytes += chunk.length;
    if (bytes > limit) {
      return;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
};
