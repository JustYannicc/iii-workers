// Only the fields used by the worker. mautrix-go v0.34.0 bridgev2/matrix/
// provisioning.go:160-171,373-423,450-469 and provisioning_v3.go:25-49,110-125.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Schema } from "effect";

import { USER } from "../homeserver.ts";

export interface Identity {
  readonly id: string;
  readonly name: string;
  readonly profile: { readonly name?: string; readonly phone?: string };
}

type Next =
  | "rotate"
  | Identity
  | { readonly status: number; readonly errcode: string };

const flow = {
  description: "Scan a QR code to pair the bridge to your Signal app",
  id: "qr",
  name: "QR",
};

// mautrix-signal v0.2612.0 pkg/signalmeow/provisioning.go:324-336.
// Deliberately unusable data. This address changes with each QR, independently of the account UUID.
export const qrData = (cycle: number) =>
  `sgnl://linkdevice?capabilities=nopni2&pub_key=c3RhbmQtaW4%3D&uuid=fixture-${cycle}`;

const reply = (response: ServerResponse, body: Schema.Json, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

// A wait advances one scripted step immediately. login.go:167-175,178-219,229-253
// and l10n.go:10-16 at mautrix-signal v0.2612.0.
export const signalBridge = (secret: string) => {
  const logins = new Map<string, Identity>();
  const next: Next[] = [];
  const pending = new Map<string, number>();
  let starts = 0;
  let transaction = 0;
  const step = (id: string) => {
    transaction += 1;
    return {
      login_id: id,
      txn_id: `bls_${String(transaction).padStart(20, "0")}`,
    };
  };
  const qr = (id: string, cycle: number) => {
    pending.set(id, cycle);
    return {
      ...step(id),
      display_and_wait: { data: qrData(cycle), type: "qr" },
      instructions: "Scan the QR code on your Signal app to log in",
      step_id: "fi.mau.signal.login.qr",
      type: "display_and_wait",
    };
  };
  const wait = (id: string, cycle: number, response: ServerResponse) => {
    pending.delete(id);
    const answer = next.shift();
    if (answer === undefined) {
      reply(response, {}, 500);
      return;
    }
    if (answer === "rotate") {
      if (cycle < 20) {
        reply(response, qr(id, cycle + 1));
        return;
      }
      reply(
        response,
        {
          errcode: "FI.MAU.BRIDGE.LOGIN_TIMED_OUT",
          error: "The QR code wasn't scanned in time, please start a new login",
        },
        410
      );
      return;
    }
    if ("errcode" in answer) {
      reply(
        response,
        {
          errcode: answer.errcode,
          error: "Signal rejected linking the device",
        },
        answer.status
      );
      return;
    }
    logins.set(answer.id, answer);
    reply(response, {
      ...step(id),
      complete: { user_login_id: answer.id },
      instructions: `Successfully logged in as ${answer.profile.phone ?? ""} / ${answer.id}`,
      step_id: "fi.mau.signal.login.complete",
      type: "complete",
    });
  };
  const handle = (
    request: IncomingMessage,
    _raw: Buffer,
    response: ServerResponse
  ) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (
      request.headers.authorization !== `Bearer ${secret}` ||
      url.searchParams.get("user_id") !== USER
    ) {
      reply(response, { errcode: "M_FORBIDDEN" }, 403);
      return;
    }
    const path = url.pathname.replace(/^\/_matrix\/provision\/v3/u, "");
    if (request.method === "GET" && path === "/login/flows") {
      reply(response, { flows: [flow] });
      return;
    }
    if (request.method === "GET" && path === "/whoami") {
      reply(response, {
        login_flows: [flow],
        logins: [...logins.values()].map((login) => ({
          ...login,
          state: { state_event: "CONNECTED" },
        })),
      });
      return;
    }
    if (request.method === "POST") {
      if (path === "/login/start/qr") {
        starts += 1;
        reply(response, qr(String(starts).padStart(20, "0"), 1));
        return;
      }
      for (const [id, cycle] of pending) {
        if (
          path === `/login/step/${id}/fi.mau.signal.login.qr/display_and_wait`
        ) {
          wait(id, cycle, response);
          return;
        }
        if (path === `/login/cancel/${id}`) {
          pending.delete(id);
          reply(response, {});
          return;
        }
      }
      if (
        path.startsWith("/logout/") &&
        logins.delete(path.slice("/logout/".length))
      ) {
        reply(response, {});
        return;
      }
    }
    reply(response, { errcode: "M_NOT_FOUND", error: "Login not found" }, 404);
  };
  return { handle, logins, next, starts: () => starts };
};
