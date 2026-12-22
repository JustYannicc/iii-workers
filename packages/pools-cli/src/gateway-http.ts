import type { Schema } from "effect";

export class NoticeError extends Error {
  readonly _tag = "NoticeError";
  override name = "NoticeError";
}
export const malformed = () =>
  new NoticeError("Unexpected gateway response. Check the gateway version.");

export const originOf = (input: string | undefined) => {
  if (
    input !== undefined &&
    /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/?$/u.test(input) &&
    URL.canParse(input)
  ) {
    return new URL(input).origin;
  }
  throw new NoticeError(
    "Use --url with a trusted HTTPS origin, without a path."
  );
};

export interface Vault {
  getPassword: () => Promise<string | null>;
  setPassword: (value: string) => Promise<void>;
  deleteCredential: () => Promise<boolean>;
}
export interface Runtime {
  readonly vault: Vault;
  readonly request: typeof fetch;
  readonly tell: (text: string) => void;
  readonly now: () => number;
  readonly pause: (milliseconds: number) => Promise<void>;
}
export const boundedBytes = async (response: Response, limit: number) => {
  if (!response.body) {
    throw malformed();
  }
  const bytes: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    if (!(chunk instanceof Uint8Array)) {
      throw malformed();
    }
    length += chunk.length;
    if (length > limit) {
      throw malformed();
    }
    bytes.push(chunk);
  }
  return Buffer.concat(bytes);
};

export const request = async (
  rt: Runtime,
  origin: string,
  path: string,
  body: Schema.Json | undefined,
  bearer: string | undefined,
  signal: AbortSignal
) => {
  if (
    originOf(origin) !== origin ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
  ) {
    throw new NoticeError("A trusted HTTPS connection is required.");
  }
  return await rt.request(origin + path, {
    ...(body === undefined
      ? { method: "GET" }
      : { method: "POST", body: JSON.stringify(body) }),
    headers: {
      "cache-control": "no-store",
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(bearer !== undefined && { authorization: `Bearer ${bearer}` }),
    },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal,
  });
};

export const managedBytes = async (response: Response, limit: number) => {
  const bytes = await boundedBytes(response, limit);
  const length = response.headers.get("content-length");
  if (
    response.headers.get("content-type")?.toLowerCase() !==
      "application/json" ||
    (length !== null && length !== String(bytes.length))
  ) {
    throw malformed();
  }
  return bytes;
};
