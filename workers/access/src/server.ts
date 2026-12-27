import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { lookAtLease } from "iii-effect-adapters/lease-look";

import { AdminComplete, AdminStart, adminSignIn } from "./admin-sign-in.ts";
import { validKey } from "./client.ts";
import { devices } from "./device.ts";
import type { Reply } from "./directory.ts";
import { DeniedError, requireValue } from "./error.ts";
import { keyId, kind as KindSchema } from "./key-page.ts";
import {
  consumeTools,
  digest,
  issue,
  login,
  logout,
  manage,
  privateReplyLimit,
  verify,
} from "./keys.ts";
import type { Transaction } from "./keys.ts";
import { provision as applyProvisioning } from "./provision.ts";
import { challengeHeader, proofFor } from "./ready.ts";
import { bindRefusal, StartupRefusalError } from "./startup.ts";
import { store as createStore } from "./store.ts";
import type { Purpose } from "./store.ts";
import type { Settings } from "./trust.ts";

type Transact = <A>(
  operation: (tx: Transaction) => A,
  purpose: Purpose
) => Promise<A>;
type Listener = (req: IncomingMessage) => Promise<Reply>;
const Bearer = /^Bearer (?<key>[a-zA-Z0-9_-]{43})$/iu;
const Input = Schema.Record(Schema.String, Schema.Json);
// Only the provisioning listener may leave loopback: a container can publish
// just what listens on all of its addresses. The internal API never does.
export const ScimHost = Schema.Literals(["127.0.0.1", "0.0.0.0"]);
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
    return await transact(
      (tx) => applyProvisioning(tx, method, url, input),
      isWrite(req, true) ? "write" : "read"
    );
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
        await transact(
          (tx) =>
            manage(tx, session, undefined, Number(list.groups?.offset ?? 0)),
          "read"
        )
      );
    }
    if (req.method !== "POST") {
      return nowrite;
    }
    const input = await read(req, 4096);
    if (path === "/access/v1/device/start") {
      const revision = await transact((tx) => tx.state.revision, "start");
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
      return ok(await transact((tx) => login(tx, subject, revision), "write"));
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
      const revision = await transact((tx) => tx.state.revision, "start");
      return ok(admin.start(request.value, revision));
    }
    if (path === "/access/v1/admin/complete") {
      const request = Schema.decodeUnknownOption(AdminComplete, strict)(input);
      if (request._tag === "None") {
        throw new DeniedError(400, "invalid_request");
      }
      const { subject, revision } = await admin.complete(request.value);
      return ok(
        await transact((tx) => login(tx, subject, revision, "admin"), "write")
      );
    }
    const key = authorization(req);
    const purpose = isWrite(req, false) ? "write" : "read";
    return ok(
      await transact(
        (tx) => authorized(tx, path, input, key),
        path === "/internal/tools/consume" ? "consume" : purpose
      )
    );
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
    // The handler has already acted. An administrator start can leave a
    // pending sign-in even when its authorization URL cannot be returned.
    throw new DeniedError(500, "outcome_unknown");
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

const mutations = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const isWrite = ({ method, url }: IncomingMessage, directory: boolean) =>
  directory
    ? mutations.has(method ?? "")
    : method === "POST" &&
      (url?.startsWith("/access/v1/") === true ||
        url === "/internal/keys/revoke" ||
        url === "/internal/tools/consume");

const unexpectedReply = (write: boolean) =>
  write
    ? new DeniedError(500, "outcome_unknown")
    : new DeniedError(503, "unavailable");

export const dispatch = async (
  req: IncomingMessage,
  res: ServerResponse,
  handle: Listener,
  directory: boolean
) => {
  let replying = false;
  try {
    const reply = await handle(req);
    replying = true;
    answer(res, directory, reply);
  } catch (error) {
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    res.removeHeader("location");
    // Only the handler can refuse a write. Building its reply can fail
    // after the change has committed.
    const write = isWrite(req, directory);
    const { status, code } =
      error instanceof DeniedError && (!replying || !write)
        ? error
        : unexpectedReply(write);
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
const listen = (
  port: number,
  host: typeof ScimHost.Type,
  directory: boolean,
  handle: Listener
) =>
  Effect.acquireRelease(
    Effect.tryPromise(async () => {
      const server = createServer(
        { requestTimeout: 10_000, headersTimeout: 5000 },
        (req, res) => {
          dispatch(req, res, handle, directory).catch(() => res.destroy());
        }
      );
      server.listen(port, host);
      await once(server, "listening");
      return server;
    }).pipe(Effect.mapError(bindRefusal(directory))),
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
  scimPort: number,
  scimHost: typeof ScimHost.Type = "127.0.0.1"
) =>
  Effect.gen(function* servePrivate() {
    const sql = yield* SqlClient.SqlClient;
    // Both judge the policy. Storing a changed one ends every session and key,
    // so a policy they refuse must stop here, before the store opens.
    const { flow, admin } = yield* Effect.try({
      try: () => ({
        flow: devices(settings.policy),
        admin: adminSignIn(settings.policy),
      }),
      catch: () => new StartupRefusalError("configuration"),
    });
    const store = createStore(
      settings.policy,
      check(token),
      lookAtLease(token)
    );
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
    const transact: Transact = async (operation, purpose) =>
      await Effect.runPromise(
        store
          .transact(operation, purpose)
          .pipe(Effect.provideService(SqlClient.SqlClient, sql))
      );
    yield* store.initialize.pipe(
      Effect.mapError(() => new StartupRefusalError("directory"))
    );
    const api = yield* listen(
      port,
      "127.0.0.1",
      false,
      privateApi(transact, flow, admin, probe)
    );
    const directory = yield* listen(
      scimPort,
      scimHost,
      true,
      provisioning(transact, settings.scimDigest)
    );
    return { api, directory, ready };
  });
