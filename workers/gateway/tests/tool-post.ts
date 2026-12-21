import assert from "node:assert/strict";
import { request } from "node:http";

export const key = "k".repeat(43);
export const post = async (
  socketPath: string,
  body: string | Buffer,
  headers: Record<string, string> = {}
) => {
  const result = Promise.withResolvers<{ status: number; body: string }>();
  const req = request(
    {
      socketPath,
      path: "/access/v1/tools",
      method: "POST",
      agent: false,
      headers: {
        "content-length": Buffer.byteLength(body),
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
        ...headers,
      },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        result.resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
        });
      });
      res.on("error", result.reject);
    }
  );
  req.on("error", result.reject);
  req.end(body);
  const answer = await result.promise;
  assert.doesNotMatch(answer.body, /private-marker/u);
  return answer;
};
