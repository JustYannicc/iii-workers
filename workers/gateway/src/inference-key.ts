// Which key a request brings. The ordinary Gateway reads it too, so nothing in
// here may import what belongs to the pool.
import type { IncomingMessage } from "node:http";

export const headersFor = (
  req: IncomingMessage,
  name: string
): string[] | undefined => {
  const normalized = name.toLowerCase();
  const values: string[] = [];
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    if (req.rawHeaders[index]?.toLowerCase() === normalized) {
      const value = req.rawHeaders[index + 1];
      if (value === undefined) {
        return;
      }
      values.push(value);
    }
  }
  if (values.length > 0) {
    return values.length === 1 ? values : undefined;
  }

  const parsed = req.headers[normalized];
  if (parsed === undefined) {
    return [];
  }
  if (Array.isArray(parsed)) {
    return;
  }
  return [parsed];
};

export const validCredential = (value: string) =>
  value.length > 0 && /^[\u0021-\u007E]+$/u.test(value) && !value.includes(",");

/** Reads the single inference credential from supported client headers. */
export const inferenceKey = (req: IncomingMessage): string | undefined => {
  const authorization = headersFor(req, "authorization");
  const apiKeys = headersFor(req, "x-api-key");
  if (authorization === undefined || apiKeys === undefined) {
    return;
  }

  let bearer: string | undefined;
  if (authorization.length === 1) {
    const match = /^Bearer[ \t]+(?<credential>[^\s,]+)$/iu.exec(
      authorization[0] ?? ""
    );
    const candidate = match?.groups?.credential;
    if (candidate === undefined || !validCredential(candidate)) {
      return;
    }
    bearer = candidate;
  }

  let apiKey: string | undefined;
  if (apiKeys.length === 1) {
    const candidate = apiKeys[0]?.trim();
    if (candidate === undefined || !validCredential(candidate)) {
      return;
    }
    apiKey = candidate;
  }

  if (bearer !== undefined && apiKey !== undefined) {
    return bearer === apiKey ? bearer : undefined;
  }
  return bearer ?? apiKey;
};
