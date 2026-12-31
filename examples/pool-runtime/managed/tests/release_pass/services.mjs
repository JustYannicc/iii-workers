// The made-up services behind the listed names. Each has an address of its own and notes what reached it.
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:https";

const [cert, key, log, ...where] = process.argv.slice(2);
const note = (entry, row) =>
  appendFileSync(log, `${JSON.stringify({ at: Date.now(), entry, ...row })}\n`);

const answers = {
  // The address the outside sees when the host asks directly. The stand-in route reports another one.
  ipify: (_, response) => response.end("192.0.2.10"),
  "1password": (_, response) => response.end("{}"),
  // Reached only when the firewall lets somebody through who has no business here.
  provider: (_, response) => response.writeHead(404).end(),
  slack: (_, response) => {
    note("slack", {});
    response.writeHead(404).end();
  },
  webhook: (body, response) => {
    note("webhook", { text: JSON.parse(body).text });
    response.end("ok");
  },
  heartbeat: (_, response) => {
    note("heartbeat", {});
    response.end("ok");
  },
};

for (const pair of where) {
  const [entry, address] = pair.split("=");
  const server = createServer(
    { cert: readFileSync(cert), key: readFileSync(key) },
    (request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString();
        if (entry === "webhook" && request.method !== "POST") {
          response.end("ok");
          return;
        }
        answers[entry](body, response);
      });
    }
  );
  // A client that does not trust this authority leaves during the handshake.
  server.on("tlsClientError", (error) =>
    note(entry, { handshake: error.code ?? "failed" })
  );
  server.listen(443, address);
}
