import { once } from "node:events";
import { createServer } from "node:http";

import { Schema } from "effect";

import type { Run } from "./context.ts";
import { query, teamRows } from "./pg.ts";

type Json = Schema.Json;
type JsonObject = Schema.JsonObject;
export const upstream = async (accountKey: string) => {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => {
      raw += c.toString("utf-8");
    });
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${accountKey}`) {
        res
          .writeHead(401, { "content-type": "application/json" })
          .end('{"error":"bad key"}');
        return;
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "proof-model", object: "model", owned_by: "proof" }],
          })
        );
        return;
      }
      const body = Schema.decodeUnknownSync(
        Schema.Struct({ stream: Schema.optional(Schema.Boolean) })
      )(JSON.parse(raw || "{}"));
      const usage = { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 };
      if (body.stream === true) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "proof-model", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "proof-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`
        );
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "c2",
          object: "chat.completion",
          created: 1,
          model: "proof-model",
          usage,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "ok" },
              finish_reason: "stop",
            },
          ],
        })
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  );
  return {
    port: address.port,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
};

const teamFieldPaths = (value: Json, prefix = ""): string[] => {
  if (Schema.is(Schema.Array(Schema.Json))(value)) {
    return value.flatMap((item, index) =>
      teamFieldPaths(item, `${prefix}[${index}]`)
    );
  }
  if (!Schema.is(Schema.JsonObject)(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => {
    const field = `${prefix}.${key}`;
    const teamField =
      /^(?:teams?|team[_-]?id|team[_-]?slug|members?|member[_-]?id|groups?|group[_-]?id)$/iu.test(
        key
      );
    return [...(teamField ? [field] : []), ...teamFieldPaths(child, field)];
  });
};

export const checkTeamAbsence = async (run: Run, expectedTurns: number) => {
  const rows = await teamRows(run.db);
  run.check(
    "team schema scan finds no populated team, member or group column",
    rows.columns > 0 && rows.found.length === 0,
    rows
  );

  const { ledger, outbox } = await run.deliveries();
  run.check(
    "no pool attempt recorded for personal traffic",
    ledger.length + outbox.length === 0,
    { ledger: ledger.length, outbox: outbox.length }
  );
  const tables = await query<{ name: string }>(
    run.db,
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema NOT IN ('pg_catalog','information_schema')
       AND table_type='BASE TABLE' AND table_name IN ('ledger_attempts','gateway_outbox')`
  );
  run.check(
    "Ledger and Gateway outbox tables were initialized",
    new Set(tables.map((table) => table.name)).size === 2,
    tables.map((table) => table.name)
  );

  const logs = await run.client.call<{
    logs: JsonObject[];
    total: number;
  }>("engine::logs::list", { limit: 10_000 });
  const turns = logs.logs.filter((entry) => {
    const { attributes } = entry;
    return (
      Schema.is(Schema.JsonObject)(attributes) &&
      attributes["iii.function"] === "gateway::turn" &&
      attributes["iii.worker"] === "gateway"
    );
  });
  const gatewayEvents = logs.logs.filter((entry) => {
    const { attributes } = entry;
    return (
      Schema.is(Schema.JsonObject)(attributes) &&
      attributes["iii.worker"] === "gateway"
    );
  });
  const eventTeamFields = gatewayEvents.flatMap((event) =>
    teamFieldPaths(event)
  );
  run.check(
    "all expected Gateway turn events are present and complete",
    logs.logs.length === logs.total && turns.length === expectedTurns,
    { exported: logs.logs.length, total: logs.total, turns: turns.length }
  );
  run.check(
    "Gateway events carry no team, member or group fields",
    eventTeamFields.length === 0,
    { fields: eventTeamFields.length }
  );

  const spans = await run.client.call<{
    spans: JsonObject[];
    total: number;
    storage: { completeness: string; known_dropped_spans: number };
  }>("engine::traces::spans", { limit: 10_000 });
  const turnSpans = spans.spans.filter(
    (span) => span.name === "call gateway::turn"
  );
  const gatewaySpans = spans.spans.filter((span) =>
    Schema.is(Schema.String)(span.name)
      ? span.name.includes("gateway::")
      : false
  );
  const traceTeamFields = gatewaySpans.flatMap((span) => teamFieldPaths(span));
  run.check(
    "all expected Gateway turn spans are present and complete",
    spans.storage.completeness === "complete" &&
      spans.storage.known_dropped_spans === 0 &&
      spans.spans.length === spans.total &&
      turnSpans.length === expectedTurns,
    {
      exported: spans.spans.length,
      total: spans.total,
      turns: turnSpans.length,
      completeness: spans.storage.completeness,
      dropped: spans.storage.known_dropped_spans,
    }
  );
  run.check(
    "Gateway spans carry no team, member or group fields",
    traceTeamFields.length === 0,
    { fields: traceTeamFields.length }
  );
};
