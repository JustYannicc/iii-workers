// Between iii-directory and the engine: counts its calls and what it receives. GET :49722 answers with the counts.
import http from "node:http";
import WebSocket, { WebSocketServer } from "ws";
const counts = { received_mb: 0 };
new WebSocketServer({ host: "127.0.0.1", port: 49721, maxPayload: 1 << 28 }).on("connection", (client, request) => {
  const engine = new WebSocket(`ws://127.0.0.1:49711${request.url}`, { maxPayload: 1 << 28 });
  const early = [];
  client.on("message", (data, binary) => {
    if (!binary) try {
      const m = JSON.parse(data.toString());
      if (m.type === "invokefunction" && /^engine::(functions|workers)::(list|info)$/.test(m.function_id)) counts[m.function_id.slice(8)] = (counts[m.function_id.slice(8)] ?? 0) + 1;
    } catch {}
    engine.readyState === WebSocket.OPEN ? engine.send(data, { binary }) : early.push([data, binary]);
  });
  engine.on("open", () => early.splice(0).forEach(([data, binary]) => engine.send(data, { binary })));
  engine.on("message", (data, binary) => { counts.received_mb += data.length / 1e6; client.send(data, { binary }); });
  for (const [a, b] of [[client, engine], [engine, client]]) { a.on("close", () => b.close()); a.on("error", () => b.terminate()); }
});
http.createServer((_, response) => response.end(JSON.stringify(counts))).listen(49722, "127.0.0.1");
