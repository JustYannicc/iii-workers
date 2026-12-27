// A stand-in mautrix bridge's provisioning API (bridgev2, v3) on loopback, answering only its
// shared secret and the worker's own user. A login by QR shows a code and holds the wait until the
// test scans it, rotates it or lets it fail; a login by phone asks the number, then shows a code.
// A test may script the next login's first step (`startWith`), to stand in for another network.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Option, Schema } from "effect";

import type { Recorded } from "./homeserver.ts";
import { USER } from "./homeserver.ts";

export const LOGIN = "41790000009";
export const PHONE = "+41 79 000 00 09";
export const PAIRING = "ABCD-EFGH";

type Json = Schema.Json;

interface Answered {
  readonly status: number;
  readonly body: Json;
}

interface Process {
  /** The held wait's answer, once the test decides it. */
  release: ((answer: Answered) => void) | undefined;
}

type Route = (
  found: Readonly<Record<string, string>>,
  body: Json | undefined
) => Answered | Promise<Answered>;

const AnyJson = Schema.fromJsonString(Schema.Json);
const Phone = Schema.Struct({
  phone_number: Schema.optionalKey(Schema.String),
});

const ok = (body: Json): Answered => ({ body, status: 200 });
const notFound: Answered = {
  body: { errcode: "M_NOT_FOUND", error: "Login not found" },
  status: 404,
};

const qrStep = (process: string, data: string): Json => ({
  display_and_wait: { data, type: "qr" },
  instructions: "Scan the QR code with the WhatsApp mobile app to log in",
  login_id: process,
  step_id: "fi.mau.whatsapp.login.qr",
  type: "display_and_wait",
});

const phoneStep = (process: string): Json => ({
  login_id: process,
  step_id: "fi.mau.whatsapp.login.phone",
  type: "user_input",
  user_input: {
    fields: [
      { id: "phone_number", name: "Phone number", type: "phone_number" },
    ],
  },
});

const codeStep = (process: string): Json => ({
  display_and_wait: { data: PAIRING, type: "code" },
  login_id: process,
  step_id: "fi.mau.whatsapp.login.code",
  type: "display_and_wait",
});

const SEARCHED = ok({
  results: [
    {
      id: "41790000001",
      identifiers: ["tel:+41790000001"],
      mxid: "@whatsapp_41790000001:chats.example.org",
      name: "Alice Example",
    },
  ],
});

/** What a logout answers while the bridge is in trouble: its status, or none for a working bridge. */
interface LogoutFailure {
  status: number | undefined;
}

interface PairingFailure {
  current?: Answered;
}

interface Orders {
  prefix: string | undefined;
}

export const bridge = (secret: string) => {
  const recorded: Recorded[] = [];
  const processes = new Map<string, Process>();
  const logins: {
    id: string;
    name: string;
    state: { error?: string; state_event: string; timestamp?: number };
  }[] = [];
  const script = new Map<"first", (process: string) => Json>();
  let counter = 0;

  /** The held wait of a login answers: its next QR, done, or a failure. */
  const settle = (process: string, answer: Answered) => {
    const found = processes.get(process);
    found?.release?.(answer);
    if (found !== undefined) {
      found.release = undefined;
    }
  };
  const held = () =>
    [...processes.entries()].flatMap(([id, each]) =>
      each.release === undefined ? [] : [id]
    );
  /**
   * The devices on the phone's own list, by the sign-in that put each there. One the bridge no
   * longer knows of stays on it.
   */
  const linked = new Map<string, string>();
  /** The sign-in whose device each login runs on. */
  const runsOn = new Map<string, string>();
  /** The phone confirmed: its device is linked, and the bridge has not said so yet. */
  const confirm = (process: string, login = LOGIN) => {
    linked.set(process, login);
  };
  /** The person scans the code: the login, by default the one LOGIN names, is made. */
  const scan = (process: string, login = LOGIN, name = PHONE) => {
    confirm(process, login);
    runsOn.set(login, process);
    // The same account signing in again is the same login, connected anew: never a second one.
    const again = logins.findIndex((each) => each.id === login);
    if (again !== -1) {
      logins.splice(again, 1);
    }
    logins.push({
      id: login,
      name,
      state: { state_event: "CONNECTED" },
    });
    settle(
      process,
      ok({
        complete: { user_login_id: login },
        login_id: process,
        step_id: "fi.mau.whatsapp.login.complete",
        type: "complete",
      })
    );
    processes.delete(process);
  };
  const rotate = (process: string, data: string) => {
    settle(process, ok(qrStep(process, data)));
  };
  const timeOut = (process: string) => {
    settle(process, {
      body: {
        errcode: "FI.MAU.BRIDGE.LOGIN_TIMED_OUT",
        error: "Login process timed out",
      },
      status: 410,
    });
  };
  /** The next login starts with this step in place of WhatsApp's. */
  const startWith = (first: (process: string) => Json) => {
    script.set("first", first);
  };

  const permissions = { maxLogins: 0 };
  const start = (flow: string): Answered => {
    // mautrix-go v0.33.0 bridgev2/matrix/provisioninglogin.go L88, L99-100 appends the limit.
    if (permissions.maxLogins > 0 && logins.length >= permissions.maxLogins) {
      return {
        body: {
          errcode: "FI.MAU.BRIDGE.TOO_MANY_LOGINS",
          error: `Maximum number of logins exceeded (${permissions.maxLogins})`,
        },
        status: 403,
      };
    }
    counter += 1;
    const process = `proc${counter}`;
    processes.set(process, { release: undefined });
    const scripted = script.get("first");
    script.delete("first");
    if (scripted !== undefined) {
      return ok(scripted(process));
    }
    return ok(
      flow === "phone" ? phoneStep(process) : qrStep(process, `QR-${counter}-1`)
    );
  };

  const pairingFailure: PairingFailure = {};
  const submit = (
    process: string,
    kind: string,
    body: Json | undefined
  ): Answered | Promise<Answered> => {
    const found = processes.get(process);
    if (found === undefined) {
      return notFound;
    }
    if (kind === "user_input") {
      if (pairingFailure.current !== undefined) {
        processes.delete(process);
        return pairingFailure.current;
      }
      const phone = Option.getOrUndefined(
        Schema.decodeUnknownOption(Phone)(body)
      )?.phone_number;
      return phone === undefined || phone === ""
        ? {
            body: { errcode: "M_BAD_JSON", error: "phone number missing" },
            status: 400,
          }
        : ok(codeStep(process));
    }
    const { promise, resolve } = Promise.withResolvers<Answered>();
    found.release = resolve;
    return promise;
  };

  /** While `on`, a stop waits until the test lets it go (`letStopsGo`), as a slow bridge. */
  const holdStops = { on: false };
  const heldStops: (() => void)[] = [];
  const letStopsGo = () => {
    for (const release of heldStops.splice(0)) {
      release();
    }
  };
  const stopping = async (process: string): Promise<Answered> => {
    if (holdStops.on) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      heldStops.push(() => {
        resolve(undefined);
      });
      await promise;
    }
    return stop(process);
  };
  const stop = (process: string): Answered => {
    settle(process, {
      body: { errcode: "FI.MAU.BRIDGE.LOGIN_CANCELLED", error: "cancelled" },
      status: 410,
    });
    return processes.delete(process) ? ok({}) : notFound;
  };

  /** While `now`, the bridge's list of logins answers 503, as a provisioning API that is down. */
  const whoamiFails = { now: false };
  /** What this bridge takes as an order; undefined for one that does not say. */
  const orders: Orders = { prefix: "!wa" };
  const whoamiWait = { until: Promise.resolve(undefined) };
  /** While `status` is set, a logout answers it and ends nothing, as a bridge in trouble. */
  const logoutFails: LogoutFailure = { status: undefined };
  /** While `on`, a logout waits until the test lets it go (`letLogoutsGo`). */
  const holdLogouts = { on: false };
  const heldLogouts: (() => void)[] = [];
  const letLogoutsGo = () => {
    for (const release of heldLogouts.splice(0)) {
      release();
    }
  };
  const loggingOut = async (login: string): Promise<Answered> => {
    if (holdLogouts.on) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      heldLogouts.push(() => {
        resolve(undefined);
      });
      await promise;
    }
    return logout(login);
  };
  const logout = (login: string): Answered => {
    if (logoutFails.status !== undefined) {
      // A 404 here is mautrix's answer to a route it does not know, not to a login it lacks.
      return {
        body:
          logoutFails.status === 404
            ? { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" }
            : { errcode: "M_UNKNOWN", error: "not now" },
        status: logoutFails.status,
      };
    }
    const at = logins.findIndex((each) => each.id === login);
    if (at === -1) {
      return notFound;
    }
    logins.splice(at, 1);
    linked.delete(runsOn.get(login) ?? "");
    return ok({});
  };

  const flows = ok({
    flows: [
      { id: "qr", name: "QR" },
      { id: "phone", name: "Pairing code" },
    ],
  });

  /**
   * The provisioning API's whoami as bridgev2 answers it (mautrix-go v0.33.0
   * bridgev2/matrix/provisioning.go L314-375, its `network` bridgev2/networkinterface.go L188-201): every login of the asking user, `user.logins`
   * (bridgev2/user.go L173-177), which is the same set a room with no receiver sends from
   * (bridgev2/portal.go L695-702). Each login carries its state twice, the deprecated top-level
   * `state_event` beside the whole `state` (status/bridgestate.go L118-138, its remote fields
   * cleared), its `name` (the login's RemoteName) and `profile`.
   */
  const whoami = (): Json => ({
    bridge_bot: "@whatsappbot:chats.example.org",
    ...(orders.prefix !== undefined && { command_prefix: orders.prefix }),
    homeserver: "chats.example.org",
    login_flows: [
      { description: "Scan a QR code", id: "qr", name: "QR" },
      { description: "Pair with a code", id: "phone", name: "Pairing code" },
    ],
    logins: logins.map((each) => ({
      id: each.id,
      name: each.name,
      profile: { phone: each.name },
      state: { timestamp: 1_765_000_000, ttl: 3600, ...each.state },
      state_event: each.state.state_event,
      state_ts: 1_765_000_000,
    })),
    network: {
      beeper_bridge_type: "whatsapp",
      default_port: 29_318,
      displayname: "WhatsApp",
      network_icon: "mxc://maunium.net/NeXNQarUbrlYBiPCpprYsRqr",
      network_id: "whatsapp",
      network_url: "https://whatsapp.com",
    },
  });

  const routes: readonly (readonly [string, RegExp, Route])[] = [
    [
      "GET",
      /^\/whoami$/u,
      async () => {
        await whoamiWait.until;
        return whoamiFails.now
          ? { body: { errcode: "M_UNKNOWN", error: "not now" }, status: 503 }
          : ok(whoami());
      },
    ],
    ["GET", /^\/login\/flows$/u, () => flows],
    [
      "POST",
      /^\/login\/start\/(?<flow>\w+)$/u,
      (found) => start(found.flow ?? ""),
    ],
    [
      "POST",
      /^\/login\/step\/(?<process>[^/]+)\/(?<step>[^/]+)\/(?<kind>[^/]+)$/u,
      async (found, body) =>
        await submit(found.process ?? "", found.kind ?? "", body),
    ],
    [
      "POST",
      /^\/login\/cancel\/(?<process>[^/]+)$/u,
      async (found) => await stopping(found.process ?? ""),
    ],
    [
      "POST",
      /^\/logout\/(?<login>[^/]+)$/u,
      async (found) => await loggingOut(found.login ?? ""),
    ],
    ["POST", /^\/search_users$/u, () => SEARCHED],
  ];

  const answerTo = async (
    method: string | undefined,
    path: string,
    body: Json | undefined
  ) => {
    const matched = routes
      .map(([wanted, pattern, route]) => ({
        found: wanted === method ? pattern.exec(path) : null,
        route,
      }))
      .find(({ found }) => found !== null);
    return matched?.found === null || matched === undefined
      ? {
          body: { errcode: "M_UNRECOGNIZED", error: "Unrecognized endpoint" },
          status: 404,
        }
      : await matched.route(matched.found.groups ?? {}, body);
  };

  const handle = async (
    request: IncomingMessage,
    raw: Buffer,
    response: ServerResponse
  ) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const query = Object.fromEntries(url.searchParams);
    const body =
      raw.length > 0
        ? Schema.decodeUnknownSync(AnyJson)(raw.toString("utf-8"))
        : undefined;
    const path = url.pathname.replace(/^\/_matrix\/provision\/v3/u, "");
    recorded.push({ body, method: request.method ?? "", path, query });
    const allowed =
      request.headers.authorization === `Bearer ${secret}` &&
      query.user_id === USER;
    const result = allowed
      ? await answerTo(request.method, path, body)
      : {
          body: { errcode: "M_UNKNOWN_TOKEN", error: "Invalid auth token" },
          status: 401,
        };
    response.writeHead(result.status, { "content-type": "application/json" });
    response.end(JSON.stringify(result.body));
  };

  return {
    confirm,
    handle,
    held,
    heldLogouts,
    heldStops,
    holdLogouts,
    holdStops,
    letLogoutsGo,
    letStopsGo,
    linked,
    orders,
    whoamiFails,
    whoamiWait,
    logins,
    logoutFails,
    pairingFailure,
    permissions,
    processes,
    recorded,
    rotate,
    scan,
    startWith,
    timeOut,
  };
};

export type Bridge = ReturnType<typeof bridge>;
