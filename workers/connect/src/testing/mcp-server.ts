// A client with raw settings, manual HTTP entries and a guard. Inventory follows
// each settings change unless a test interrupts it.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import type { TestLayerOptions } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import {
  configurationGet,
  configurationSet,
  guardHold,
  guardRelease,
  guardStatus,
  mcpConfigurationId,
  mcpConfigValidate,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersApprove,
  mcpServersList,
  SuggestedEntry,
} from "../callees.ts";
import { mcpAccountsChanged } from "../contracts.ts";

export const configuration = "example-mcp-settings";
const redirect = "https://console.example.com/mcp-client/oauth/callback";
const fingerprint = (url: string) =>
  createHash("sha256").update(JSON.stringify({ url })).digest("hex");
const down = (functionId: string) =>
  Effect.fail(
    new CallFailed({ functionId, code: "TIMEOUT", message: "unavailable" })
  );

type Intercept = NonNullable<TestLayerOptions["intercept"]>;
type Listed = (typeof mcpServersList.output.Type)["servers"][number];
interface Settings {
  mcpServers: Record<string, Schema.Json>;
  [key: string]: Schema.Json;
}

export class ServerStandIn {
  settings: Settings = { mcpServers: {} };
  servers = new Map<string, Listed>();
  held = new Set<string>();
  calls: string[] = [];
  validated: object[] = [];
  approved: object[] = [];
  session: unknown;
  state = "ready";
  privateAddresses: string | undefined;
  supportsHold = true;
  guardMode: "default_deny" | "list" = "default_deny";
  id = configuration;
  reads = 0;
  writes = 0;
  fail = new Set<string>();
  lose = new Set<string>();
  private answer(id: string, value: Schema.Json) {
    return this.lose.has(id) ? down(id) : Effect.succeed(value);
  }
  onRead?: (client: ServerStandIn) => void;
  onWrite?: (client: ServerStandIn) => void;

  load() {
    for (const server of this.servers.keys()) {
      if (!Object.hasOwn(this.settings.mcpServers, server)) {
        this.servers.delete(server);
      }
    }
    for (const [name, entry] of Object.entries(this.settings.mcpServers)) {
      if (!Schema.is(SuggestedEntry)(entry)) {
        continue;
      }
      if (this.servers.get(name)?.target === entry.url) {
        continue;
      }
      this.servers.set(name, {
        name,
        auth: "none",
        approved: false,
        manual: true,
        since: 1,
        state: "unapproved",
        target: entry.url,
        transport: "http",
        fingerprint: fingerprint(entry.url),
      });
    }
  }

  private readonly settingsAndGuard: Intercept = (
    { functionId, payload },
    proceed
  ) => {
    switch (functionId) {
      case mcpConfigurationId.id: {
        return Effect.succeed({ id: this.id });
      }
      case configurationGet.id: {
        const { id, raw } = Schema.decodeUnknownSync(configurationGet.input)(
          payload
        );
        if (!raw || id !== configuration) {
          return down(functionId);
        }
        this.reads += 1;
        this.onRead?.(this);
        return Effect.succeed({ id, value: structuredClone(this.settings) });
      }
      case configurationSet.id: {
        const { id, value } = Schema.decodeUnknownSync(configurationSet.input)(
          payload
        );
        const root: unknown = value;
        if (
          id !== configuration ||
          !Schema.is(
            Schema.Struct({
              mcpServers: Schema.Record(Schema.String, Schema.Json),
            })
          )(root)
        ) {
          return down(functionId);
        }
        this.writes += 1;
        this.settings = structuredClone(root);
        this.load();
        this.onWrite?.(this);
        return this.answer(functionId, {});
      }
      case mcpConfigValidate.id: {
        const { mcpServers } = Schema.decodeUnknownSync(
          mcpConfigValidate.input
        )(payload);
        this.validated.push(mcpServers);
        return Effect.succeed({
          servers: Object.fromEntries(
            Object.entries(mcpServers).map(([name, entry]) => [
              name,
              { ok: true, fingerprint: fingerprint(entry.url) },
            ])
          ),
        });
      }
      case guardStatus.id: {
        return Effect.succeed({
          deny: [],
          hooked: true,
          mode: this.guardMode,
          readOnlyOnly: [],
          ...(this.supportsHold && {
            held_servers:
              this.guardMode === "default_deny" ? [...this.held] : [],
          }),
        });
      }
      case guardHold.id: {
        const { server } = Schema.decodeUnknownSync(guardHold.input)(payload);
        this.held.add(server);
        return this.answer(functionId, {
          server,
          held: true,
          added_to_gate: true,
        });
      }
      case guardRelease.id: {
        const { server } = Schema.decodeUnknownSync(guardRelease.input)(
          payload
        );
        this.held.delete(server);
        return Effect.succeed({ server, held: false });
      }
      default: {
        return proceed;
      }
    }
  };

  intercept: Intercept = (request, proceed) => {
    const { functionId, payload } = request;
    // Service registration checks ownership with a prefix. Leave those reads
    // to the test engine where the stand-ins run together.
    if (
      functionId.startsWith("state::") ||
      (functionId === "engine::functions::list" &&
        Schema.is(Schema.Struct({ prefix: Schema.String }))(payload))
    ) {
      return proceed;
    }
    this.calls.push(functionId);
    if (this.fail.has(functionId)) {
      return down(functionId);
    }
    switch (functionId) {
      case mcpServersList.id: {
        return Effect.succeed({
          servers: [...this.servers.values()],
          callback_url: redirect,
          ...(this.privateAddresses !== undefined && {
            private_addresses: this.privateAddresses,
          }),
        });
      }
      case mcpServersApprove.id: {
        const input = Schema.decodeUnknownSync(mcpServersApprove.input)(
          payload
        );
        this.approved.push(input);
        const row = this.servers.get(input.server);
        if (row?.fingerprint !== input.fingerprint) {
          return Effect.succeed({ approved: false });
        }
        this.servers.set(input.server, {
          ...row,
          approved: true,
          state: this.state,
        });
        return this.answer(functionId, { approved: true });
      }
      case "engine::functions::list": {
        return Effect.succeed({
          functions: [
            { function_id: mcpLoginStart.id, worker_name: "mcp-client" },
          ],
        });
      }
      case mcpLoginStart.id:
      case mcpLoginSignOut.id: {
        const input = Schema.decodeUnknownSync(mcpLoginStart.input)(payload);
        if ("server" in input) {
          return down(functionId);
        }
        const row = this.servers.get(input.manual_server);
        if (
          row?.approved !== true ||
          row.fingerprint !== input.manual_fingerprint
        ) {
          return down(functionId);
        }
        if (functionId === mcpLoginSignOut.id) {
          this.servers.set(row.name, { ...row, state: "needs_login" });
          return Effect.succeed({ state: "needs_login" });
        }
        this.session = input;
        return Effect.succeed({
          authorize_url: `https://login.example.com/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirect)}`,
          expires_at: 100,
          redirect_uri: redirect,
        });
      }
      case mcpAccountsChanged.id: {
        return Effect.succeed({});
      }
      default: {
        return this.settingsAndGuard(request, proceed);
      }
    }
  };
}
