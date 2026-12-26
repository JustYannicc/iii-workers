import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener } from "node:http";

import { Schema } from "effect";

import { NoticeError, malformed } from "./access.ts";
import { requireReply, unknownSlot } from "./admin-http.ts";
import type { AdminSession } from "./admin-http.ts";
import { withAdmin } from "./admin-session.ts";
import type { Terminal } from "./cli.ts";

export type OpenBrowser = (address: string) => Promise<void> | void;

// CLIProxyAPI's public OAuth registrations. A gateway cannot substitute
// a different browser destination, app or local return address.
const providers = [
  {
    endpoint: "https://auth.openai.com/oauth/authorize",
    client: "app_EMoamEEZ73f0CkXaXp7hrann",
    redirect: "http://localhost:1455/auth/callback",
    fixed: {
      scope: "openid email profile offline_access",
      prompt: "login",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
    },
  },
  {
    endpoint: "https://claude.ai/oauth/authorize",
    client: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    redirect: "http://localhost:54545/callback",
    fixed: {
      scope:
        "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload",
      code: "true",
    },
  },
];

const unique = (query: URLSearchParams) =>
  new Set(query.keys()).size === query.size;

export const authorization = (value: Schema.Json) => {
  if (
    !Schema.is(Schema.Struct({ url: Schema.String }))(value) ||
    !URL.canParse(value.url)
  ) {
    throw malformed();
  }
  const provider = providers.find((candidate) =>
    value.url.startsWith(`${candidate.endpoint}?`)
  );
  const url = new URL(value.url);
  const params = url.searchParams;
  const state = params.get("state") ?? "";
  if (
    !provider ||
    url.href !== value.url ||
    value.url.includes("#") ||
    !unique(params) ||
    params.size !== 6 + Object.keys(provider.fixed).length ||
    Object.entries(provider.fixed).some(
      ([key, expected]) => params.get(key) !== expected
    ) ||
    params.get("client_id") !== provider.client ||
    params.get("response_type") !== "code" ||
    params.get("redirect_uri") !== provider.redirect ||
    !/^[a-f0-9]{64}$/u.test(state) ||
    params.get("code_challenge_method") !== "S256" ||
    !/^[\w-]{43}$/u.test(params.get("code_challenge") ?? "")
  ) {
    throw malformed();
  }
  return { url: value.url, redirect: new URL(provider.redirect), state };
};
type Pending = ReturnType<typeof authorization>;

const callbackOf = (req: IncomingMessage, { redirect, state }: Pending) => {
  const target = req.url ?? "";
  if (
    req.method !== "GET" ||
    req.headersDistinct.host?.length !== 1 ||
    req.headers.host !== redirect.host ||
    !target.startsWith(`${redirect.pathname}?`) ||
    target.includes("#") ||
    target.length > 4096 ||
    req.headers["transfer-encoding"] !== undefined ||
    (req.headers["content-length"] ?? "0") !== "0"
  ) {
    return;
  }
  const params = new URLSearchParams(
    target.slice(redirect.pathname.length + 1)
  );
  const code = params.get("code") ?? "";
  // In particular, never pass a second state embedded in a decoded code.
  if (
    !unique(params) ||
    params.has("error") ||
    params.get("state") !== state ||
    !/^[\w.~-]{1,1000}$/u.test(code)
  ) {
    return;
  }
  return `${redirect.href}?${new URLSearchParams({ code, state }).toString()}`;
};

const expire = async (signal: AbortSignal): Promise<never> => {
  if (!signal.aborted) {
    await once(signal, "abort");
  }
  throw new NoticeError("Sign-in expired. Start again.");
};
const receive = async (
  open: OpenBrowser,
  pending: Pending,
  timeout: number
) => {
  if (timeout <= 0) {
    throw new NoticeError("Sign-in expired. Start again.");
  }
  const ready = Promise.withResolvers<string>();
  let consumed = false;
  const handle: RequestListener = (req, res) => {
    const callback = consumed ? undefined : callbackOf(req, pending);
    res.writeHead(callback === undefined ? 400 : 200, {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-type": "text/plain",
      "content-security-policy": "default-src 'none'",
      connection: "close",
    });
    if (callback === undefined) {
      res.end("Invalid sign-in response.");
      return;
    }
    consumed = true;
    res.end("Response received. Return to the terminal.", () => {
      ready.resolve(callback);
    });
  };
  const v4 = createServer(handle);
  const v6 = createServer(handle);
  const port = Number(pending.redirect.port);
  const deadline = AbortSignal.timeout(timeout);
  try {
    try {
      v4.listen({ port, host: "127.0.0.1", exclusive: true });
      await once(v4, "listening");
      v6.listen({ port, host: "::1", ipv6Only: true, exclusive: true });
      await once(v6, "listening");
    } catch {
      throw new NoticeError(
        "Cannot reserve both loopback addresses for sign-in. Close competing logins and try again."
      );
    }
    const [, callback] = await Promise.race([
      Promise.all([open(pending.url), ready.promise]),
      expire(deadline),
    ]);
    return callback;
  } finally {
    for (const server of [v4, v6]) {
      server.close();
      server.closeAllConnections();
    }
  }
};

const draining =
  "Routing stopped. The credential clear is unconfirmed. Run pools admin disconnect <account> --url <same-origin> to finish or confirm it before any new sign-in.";

// A gateway from before the detail refuses the field like an unknown slot.
const askStatus = async (
  admin: Pick<AdminSession, "post">,
  account: string
) => {
  try {
    return await admin.post("status", { account, detail: true });
  } catch (error) {
    if (error instanceof NoticeError && error.message === unknownSlot) {
      return await admin.post("status", { account });
    }
    throw error;
  }
};

export const connectAccount = async (
  rt: Terminal,
  account: string | undefined,
  url: string | undefined,
  command: "sign-in" | "status" | "disconnect"
) => {
  if (account === undefined || !/^[a-z][a-z0-9-]{0,47}$/u.test(account)) {
    throw new NoticeError(
      command === "disconnect"
        ? "Use pools admin disconnect <account> with a configured account name."
        : "Use pools sign-in <account> with a configured account name."
    );
  }
  await withAdmin(rt, url, async (admin) => {
    if (command === "disconnect") {
      const result = requireReply(
        Schema.Struct({
          state: Schema.Literals(["disconnected", "disconnecting"]),
        }),
        await admin.post("disconnect", { account }),
        "disconnect"
      );
      if (result.state === "disconnecting") {
        throw new NoticeError(draining);
      }
      rt.tell(
        "Account disconnected. Routing has stopped and the stored credential was cleared. Revoke access at the provider separately."
      );
      return;
    }
    if (command === "status") {
      const result = requireReply(
        Schema.Struct({
          state: Schema.Literals([
            "connected",
            "disconnected",
            "disconnecting",
            "admin_disconnected",
            "pending",
            "uncertain",
          ]),
          reason: Schema.optionalKey(Schema.String),
        }),
        await askStatus(admin, account)
      );
      if (result.state === "admin_disconnected") {
        rt.tell(
          "Account disconnected by an administrator. Routing has stopped."
        );
        return;
      }
      if (result.state === "pending" && result.reason === "secret_store") {
        rt.tell(
          "Account pending. Its sign-in is waiting for the secret store. Do nothing: the pool tries again by itself for up to 90 minutes. Do not disconnect the account now, that would throw the sign-in away."
        );
        return;
      }
      const guidance = {
        disconnecting: draining,
        uncertain:
          "The pool can't tell whether the last sign-in or renewal still holds, so the account is out. Run pools admin disconnect <account> --url <same-origin>, then pools sign-in <account> --url <same-origin>. The pool keeps running.",
        pending:
          "A sign-in or renewal is under way. Check status again on the same gateway in five minutes.",
        connected:
          "Status can't tell which provider account is connected. An older credential may still be active. If you tried to switch accounts, confirm with the account owner or start a new sign-in on the same gateway and check the identity on the provider's consent page.",
        disconnected:
          "Start a new sign-in with pools sign-in <account> --url <same-origin>.",
      };
      rt.tell(`Account ${result.state}. ${guidance[result.state]}`);
      return;
    }
    const deadline = Math.min(admin.expiresAt, rt.now() + 300_000);
    const pending = authorization(await admin.post("connect", { account }));
    const callback = await receive(
      rt.openBrowser,
      pending,
      deadline - rt.now()
    );
    if (rt.now() >= deadline) {
      throw new NoticeError("Account sign-in expired. Start again.");
    }
    const result = requireReply(
      Schema.Union([
        Schema.Struct({ connected: Schema.Literal(true) }),
        Schema.Struct({
          connected: Schema.Literal(false),
          confirmation: Schema.optionalKey(
            Schema.Struct({
              written: Schema.Literal(true),
              check: Schema.Literal("/pool/v1/sign-in/status"),
            })
          ),
        }),
      ]),
      await admin.post("finish", { account, callback }),
      "finish"
    );
    rt.tell(
      result.connected
        ? "Account connected."
        : "Sign-in stored. Connectivity is not confirmed yet. Run pools admin status <account> --url <same-origin>. Never resubmit the callback."
    );
  });
};
