// The address page and the provider, each on its own made-up address. Every connection is written down with the
// address it came from: that is the proof of which way traffic left.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:https";

import { serveUsage } from "./usage.mjs";

const { LAB_STATE, LAB_LOG, LAB_ADDRESS, LAB_PROVIDER, LAB_CERT, LAB_KEY } =
  process.env;
const note = (what, from) =>
  appendFileSync(
    LAB_LOG,
    `${JSON.stringify({ at: Date.now() / 1000, from, what })}\n`
  );
const clean = (address) => address?.replace("::ffff:", "") ?? "gone";

const page = createServer(
  { cert: readFileSync(LAB_CERT), key: readFileSync(LAB_KEY) },
  (request, response) => {
    // A connection kept from before the page went away is gone too.
    if (existsSync(`${LAB_STATE}/address-page-down`)) {
      request.socket.destroy();
      return;
    }
    // The real page keeps connections open. Closing them shows an office's present address each time.
    const kept = existsSync(`${LAB_STATE}/address-page-keeps`);
    response.writeHead(200, {
      ...(kept ? {} : { connection: "close" }),
      "content-type": "text/plain",
    });
    response.end(clean(request.socket.remoteAddress));
  }
);
page.keepAliveTimeout = 75_000;
page.on("connection", (socket) => {
  const down = existsSync(`${LAB_STATE}/address-page-down`);
  note(down ? "address refused" : "address", clean(socket.remoteAddress));
  if (down) socket.destroy();
});
// An untrusted certificate ends here. It is the expected end for the unchanged worker.
page.on("tlsClientError", (error, socket) =>
  note(`address tls ${error.code ?? "failed"}`, clean(socket.remoteAddress))
);

const provider = serveUsage(0);
provider.on("connection", (socket) =>
  note("provider", clean(socket.remoteAddress))
);
// A request that got here was not lost on the way.
provider.on("request", (request) =>
  note(
    request.method === "POST" ? "turn arrives" : "other request arrives",
    clean(request.socket.remoteAddress)
  )
);
page.listen(443, LAB_ADDRESS, () =>
  provider.listen(443, LAB_PROVIDER, () => note("listening", LAB_PROVIDER))
);
