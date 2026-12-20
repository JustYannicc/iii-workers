import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { AdminComplete, AdminStart, adminSignIn } from "./admin-sign-in.ts";
import { validKey } from "./client.ts";
import { devices } from "./device.ts";
import { scim } from "./directory.ts";
import type { Reply } from "./directory.ts";
import { DeniedError, requireValue } from "./error.ts";
import { keyId, kind as KindSchema } from "./key-page.ts";
import {
  consumeTools,
  digest,
  invalidate,
  issue,
  login,
  logout,
  manage,
  privateReplyLimit,
  verify,
} from "./keys.ts";
import type { Transaction } from "./keys.ts";
import { challengeHeader, proofFor } from "./ready.ts";
import { store as createStore } from "./store.ts";
import type { Settings } from "./trust.ts";

type Transact = <A>(operation: (tx: Transaction) => A) => Promise<A>;
type Listener = (req: IncomingMessage) => Promise<Reply>;
const Bearer = /^Bearer (?<key>[a-zA-Z0-9_-]{43})$/iu;
const Input = Schema.Record(Schema.String, Schema.Json);
const nowrite = { status: 404 };
const strict = { onExcessProperty: "error" } as const;

const authorization = (req: IncomingMessage) => {
  if (req.headersDistinct.authorization?.length !== 1) {
    throw new DeniedError();
  }
  return requireValue(
    Bearer.exec(req.headers.authorization ?? "")?.groups?.key,
    401,
    "access_denied"
  );
};
const read = async (req: IncomingMessage, max: number) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) {
      throw new DeniedError(400);
    }
    size += chunk.length;
    if (size > max) {
      throw new DeniedError(413);
    }
    chunks.push(chunk);
  }
  if (!size) {
    return {};
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
    if (Schema.is(Input)(value)) {
      return value;
    }
  } catch {
    throw new DeniedError(400, "invalidSyntax");
  }
  throw new DeniedError(400, "invalidSyntax");
};

const provisioning =
  (transact: Transact, expected: string): Listener =>
  async (req) => {
    if (
      !timingSafeEqual(
        Buffer.from(digest(authorization(req))),
        Buffer.from(expected)
      )
    ) {
      throw new DeniedError();
    }
    const method = req.method ?? "";
    const url = new URL(req.url ?? "", "http://127.0.0.1");
    const input = await read(req, 1024 * 1024);
    return await transact((tx) => {
      const before = {
        users: tx.state.users,
        groups: structuredClone(tx.state.groups),
      };
      const { reply, target } = scim(tx.state, method, url, input);
      if (target !== undefined) {
        invalidate(tx, before);
        tx.audit.push({ actor: "directory", action: `scim.${method}`, target });
      }
      return reply;
    });
  };

const ok = <T>(body: T) => ({ status: 200, body });

const authorized = (
  tx: Transaction,
  path: string,
  input: Schema.JsonObject,
  key: string
) => {
  switch (path) {
    case "/access/v1/logout": {
      return logout(tx, key);
    }
    case "/access/v1/keys/issue":
    case "/access/v1/keys/rotate": {
      if (!Schema.is(KindSchema)(input.kind)) {
        throw new DeniedError(400, "invalid_request");
      }
      return issue(
        tx,
        key,
        input.kind,
        path.endsWith("/rotate"),
        input.includeCredential === true
      );
    }
    case "/internal/verify": {
      return verify(tx, key, "verify");
    }
    case "/internal/tools": {
      return verify(tx, key, "tools");
    }
    case "/internal/tools/consume": {
      return consumeTools(tx, key);
    }
    case "/internal/session": {
      const session = verify(tx, key, "session");
      if (Buffer.byteLength(JSON.stringify(session)) > privateReplyLimit) {
        throw new DeniedError(503, "unavailable");
      }
      return session;
    }
    case "/internal/keys/revoke": {
      if (
        !Schema.is(keyId)(input.credential) ||
        Object.keys(input).length !== 1
      ) {
        throw new DeniedError(400);
      }
      return manage(tx, key, input.credential);
    }
    default: {
      throw new DeniedError(404);
    }
  }
};

const keyList = /^\/internal\/keys(?:\?offset=(?<offset>[0-9]{1,9}))?$/u;
const privateApi =
  (
    transact: Transact,
    flow: ReturnType<typeof devices>,
    admin: ReturnType<typeof adminSignIn>,
    probe: Listener
  ): Listener =>
  async (req) => {
    const path = req.url ?? "";
    if (req.method === "GET" && path === "/internal/ready") {
      return await probe(req);
    }
    const list = keyList.exec(path);
    if (req.method === "GET" && list) {
      const session = authorization(req);
      return ok(
        await transact((tx) =>
          manage(tx, session, undefined, Number(list.groups?.offset ?? 0))
        )
      );
    }
    if (req.method !== "POST") {
      return nowrite;
    }
    const input = await read(req, 4096);
    if (path === "/access/v1/device/start") {
      const revision = await transact((tx) => tx.state.revision);
      return ok(await flow.start(revision));
    }
    if (path === "/access/v1/device/poll") {
      if (
        !Schema.is(Schema.String)(input.deviceCode) ||
        !validKey.test(input.deviceCode)
      ) {
        throw new DeniedError(400, "expired_token");
      }
      const { subject, revision } = await flow.poll(input.deviceCode);
      return ok(await transact((tx) => login(tx, subject, revision)));
    }
    if (
      !admin.configured &&
      (path === "/access/v1/admin/start" ||
        path === "/access/v1/admin/complete")
    ) {
      return nowrite;
    }
    if (path === "/access/v1/admin/start") {
      const request = Schema.decodeUnknownOption(AdminStart, strict)(input);
      if (request._tag === "None") {
        throw new DeniedError(400, "invalid_request");
      }
      admin.admit(request.value);
      const revision = await transact((tx) => tx.state.revision);
      return ok(admin.start(request.value, revision));
    }
    if (path === "/access/v1/admin/complete") {
      const request = Schema.decodeUnknownOption(AdminComplete, strict)(input);
      if (request._tag === "None") {
        throw new DeniedError(400, "invalid_request");
      }
      const { subject, revision } = await admin.complete(request.value);
      return ok(await transact((tx) => login(tx, subject, revision, "admin")));
    }
    const key = authorization(req);
    return ok(await transact((tx) => authorized(tx, path, input, key)));
  };

const answer = (
  res: ServerResponse,
  directory: boolean,
  { body, status, location }: Reply
) => {
  const json = JSON.stringify(body);
  if (
    !directory &&
    json !== undefined &&
    Buffer.byteLength(json) > privateReplyLimit
  ) {
    throw new DeniedError(503);
  }
  res.setHeader("cache-control", "no-store");
  res.setHeader(
    "content-type",
    directory ? "application/scim+json" : "application/json"
  );
  if (location !== undefined) {
    res.setHeader("location", location);
  }
  res.writeHead(status);
  res.end(json);
};

const dispatch = async (
  req: IncomingMessage,
  res: ServerResponse,
  handle: Listener,
  directory: boolean
) => {
  try {
    answer(res, directory, await handle(req));
  } catch (error) {
    const { status, code } =
      error instanceof DeniedError
        ? error
        : new DeniedError(503, "unavailable");
    const body = {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: String(status),
      detail:
        code === "outcome_unknown"
          ? "Check the directory before repeating the change."
          : undefined,
      scimType: status === 400 || status === 409 ? code : undefined,
    };
    answer(res, directory, {
      status,
      body: directory ? body : { error: code },
    });
  }
};
const listen = (port: number, directory: boolean, handle: Listener) =>
  Effect.acquireRelease(
    Effect.tryPromise(async () => {
      const server = createServer(
        { requestTimeout: 10_000, headersTimeout: 5000 },
        (req, res) => {
          dispatch(req, res, handle, directory).catch(() => res.destroy());
        }
      );
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      })
  );

export const listeners = (
  token: Generation,
  settings: Settings,
  port: number,
  scimPort: number
) =>
  Effect.gen(function* servePrivate() {
    const sql = yield* SqlClient.SqlClient;
    const store = createStore(settings.policy, check(token));
    const ready = store.ready.pipe(
      Effect.provideService(SqlClient.SqlClient, sql)
    );
    const probe: Listener = async (req) => {
      const challenges = req.headersDistinct[challengeHeader];
      const { localPort } = req.socket;
      if (
        localPort === undefined ||
        challenges?.length !== 1 ||
        req.headers.authorization !== undefined ||
        req.headers.cookie !== undefined
      ) {
        return { status: 503, body: { ready: false } };
      }
      const proof = proofFor(token, localPort, challenges[0] ?? "");
      if (proof === undefined || !(await Effect.runPromise(ready))) {
        return { status: 503, body: { ready: false } };
      }
      return ok({ ready: true, proof });
    };
    const transact: Transact = async (operation) =>
      await Effect.runPromise(
        store
          .transact(operation)
          .pipe(Effect.provideService(SqlClient.SqlClient, sql))
      );
    yield* store.initialize;
    const flow = devices(settings.policy);
    const admin = adminSignIn(settings.policy);
    const api = yield* listen(
      port,
      false,
      privateApi(transact, flow, admin, probe)
    );
    const directory = yield* listen(
      scimPort,
      true,
      provisioning(transact, settings.scimDigest)
    );
    return { api, directory, ready };
  });
