import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation, memoryState } from "iii-effect";

import { McpServerRefused, mcpServersPropose } from "../src/contracts.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpServersDismissLive,
  mcpServersProposeLive,
} from "../src/mcp-proposals.ts";
import { mcpServersAddLive } from "../src/mcp-server-add.ts";
import { McpLookup } from "../src/mcp-server-address.ts";
import { mcpServersRemoveLive } from "../src/mcp-server-remove.ts";
import { Operator, operatorFromEnv } from "../src/operator.ts";
import { ServerStandIn } from "../src/testing/mcp-server.ts";
import type { World } from "./harness.ts";
import { mcpWorld } from "./mcp-world.ts";

export const address = "https://mcp.example.com/mcp";
export const server = "example-com-1";
export const propose = (url = address, worker = "Research", chat?: string) =>
  mcpServersProposeLive
    .handler({
      address: url,
      name: "Agent's choice",
      why: "Find documentation",
    })
    .pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { worker, function: undefined, invocation: undefined },
        recognised: Effect.succeed("recognised" as const),
        metadata: { __harness_session: chat },
        functionId: mcpServersPropose.id,
        invocationId: "example",
        within: undefined,
      })
    );

export const add = (url = address) =>
  mcpServersAddLive.handler({ address: url });
export const accept = (proposal: string) =>
  mcpServersAddLive.handler({ proposal });
export const dismiss = (proposal: string) =>
  mcpServersDismissLive.handler({ proposal });
export const list = mcpAccountsListLive.handler({});
export const remove = ({
  revision,
  server: name,
}: {
  revision: string;
  server: string;
}) => mcpServersRemoveLive.handler({ revision, server: name });

export const serverWorld = (mode?: string) => {
  const client = new ServerStandIn();
  const storage = memoryState();
  const dns = { calls: Array.of<string>(), answers: ["2001:db9::1"] };
  const start = () =>
    mcpWorld({
      intercept: (request, proceed) => {
        if (request.functionId.startsWith("state::")) {
          return Effect.sync(
            () => storage(request.functionId, request.payload)?.value
          );
        }
        return client.intercept(request, proceed);
      },
    });
  let world = start();
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<World["layer"]>>
  ) => {
    const result = await world.run(
      effect.pipe(
        Effect.provideService(
          Operator,
          operatorFromEnv({ CONNECT_MCP_ADD: mode })
        ),
        Effect.provideService(McpLookup, (host) => {
          dns.calls.push(host);
          return Effect.succeed(dns.answers.map((ip) => ({ address: ip })));
        })
      )
    );
    assert.ok(Exit.isSuccess(result), String(result));
    return result.value;
  };
  const refused = async <A>(
    effect: Effect.Effect<A, McpServerRefused, Layer.Success<World["layer"]>>
  ) => {
    const error = await run(Effect.flip(effect));
    assert.ok(error instanceof McpServerRefused);
    assert.ok(error.reason);
    return error.code;
  };
  const suggest = async () => {
    const answer = await run(propose());
    assert.ok(answer.proposed);
    return answer.id;
  };
  const row = async () => {
    const result = await run(list);
    assert.equal(result.proposed?.length ?? 0, 0);
    assert.equal(result.manual?.length, 1);
    const one = result.manual?.[0];
    assert.ok(one?.added_here);
    return one;
  };
  return {
    client,
    storage,
    run,
    dns,
    refused,
    row,
    suggest,
    restart: () => {
      world = start();
    },
  };
};
