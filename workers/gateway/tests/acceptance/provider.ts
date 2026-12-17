import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

import { isString } from "effect/Predicate";

import { marker } from "./privacy.ts";

export const model = "synthetic-chat";
export const origin = (port: number) => `http://127.0.0.1:${port}`;

export const provider = async (scope: AsyncDisposableStack) => {
  const canaries = { account: marker(), prompt: marker(), reply: marker() };
  const attempts: boolean[] = [];
  const server = createServer((req, res) => {
    const authorized =
      req.headers.authorization === `Bearer ${canaries.account}`;
    const route = req.method === "POST" && req.url === "/v1/chat/completions";
    const answer = async () => {
      const body = await text(req);
      const valid =
        authorized &&
        route &&
        body.includes(canaries.prompt) &&
        body.includes(model);
      attempts.push(valid);
      if (!valid) {
        res.writeHead(400).end();
        return;
      }
      const content = canaries.reply;
      const usage = {
        completion_tokens: 3,
        prompt_tokens: 12,
        total_tokens: 15,
      };
      if (/"stream"\s*:\s*true/u.test(body)) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = {
          id: "chatcmpl-stream",
          object: "chat.completion.chunk",
          model,
          choices: [{ index: 0, delta: { content }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        // Stay open until the proxy is interrupted.
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion",
          model,
          usage,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: "stop",
            },
          ],
        })
      );
    };
    answer().catch(() => res.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  scope.defer(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || isString(address)) {
    throw new Error("No synthetic provider address");
  }
  return { attempts, canaries, port: address.port };
};
