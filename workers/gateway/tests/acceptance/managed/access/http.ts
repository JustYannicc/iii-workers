import { request } from "node:http";
import type { OutgoingHttpHeaders } from "node:http";

import { Schema } from "effect";

const JsonObject = Schema.Record(Schema.String, Schema.Json);
const decodeObject = Schema.decodeUnknownSync(JsonObject);

export interface Reply {
  readonly status: number;
  readonly body: Schema.JsonObject | undefined;
}

export const post = async (
  socket: string,
  route: string,
  body: Schema.JsonObject,
  bearer?: string
): Promise<Reply> => {
  const payload = Buffer.from(JSON.stringify(body));
  const headers: OutgoingHttpHeaders = {
    "content-type": "application/json",
    "content-length": String(payload.byteLength),
  };
  if (bearer !== undefined) {
    headers.authorization = `Bearer ${bearer}`;
  }
  const result = Promise.withResolvers<Reply>();
  const req = request(
    {
      socketPath: socket,
      method: "POST",
      path: route,
      headers,
      timeout: 10_000,
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("error", (error) => {
        result.reject(error);
      });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf-8");
        let bodyValue: Schema.JsonObject | undefined;
        try {
          bodyValue =
            text.length === 0 ? undefined : decodeObject(JSON.parse(text));
        } catch {
          result.reject(new Error(`managed ${route} returned invalid JSON`));
          return;
        }
        result.resolve({ status: res.statusCode ?? 0, body: bodyValue });
      });
    }
  );
  req.once("timeout", () => {
    req.destroy(new Error(`managed ${route} timed out`));
  });
  req.once("error", (error) => {
    result.reject(error);
  });
  req.end(payload);
  return await result.promise;
};

export const field = (body: Schema.JsonObject | undefined, name: string) => {
  const value = body?.[name];
  if (!Schema.is(Schema.String)(value)) {
    throw new Error(`managed reply is missing ${name}`);
  }
  return value;
};
