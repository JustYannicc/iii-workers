import { createHash, randomBytes } from "node:crypto";

import { Schema } from "effect";

import { NoticeError, current, malformed, originOf } from "./access.ts";
import { adminPost, requireReply, unconfirmed } from "./admin-http.ts";
import type { AdminSession } from "./admin-http.ts";
import { callbackPort, loopbackCode } from "./admin-loopback.ts";
import type { Terminal } from "./cli.ts";
import { LogoutRefusedError } from "./credential-reply.ts";
import { runRebaselineChild } from "./rebaseline.ts";

export const adminWarning =
  "Approve only an administrator sign-in you started. Never share the callback address. Whoever started the sign-in can use it to finish.";
const token = /^[\w-]{43}$/u;
const Start = Schema.Struct({
  url: Schema.String,
  expiresIn: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })),
});
const Grant = Schema.Struct({
  session: Schema.String.check(Schema.isPattern(token)),
  expiresAt: Schema.Int,
});

const authorizationUrl = (url: string) => {
  const parsed = URL.parse(url);
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.href !== url ||
    url.includes("#")
  ) {
    throw malformed();
  }
  return parsed;
};
const authorization = (
  data: Schema.Json,
  challenge: string,
  started: number
) => {
  const { url, expiresIn } = requireReply(Start, data);
  const parsed = authorizationUrl(url);
  const params = parsed.searchParams;
  const state = params.get("state") ?? "";
  // Access names its own port when the pool fixes one. Nothing but the port may
  // differ from the address this command offered.
  const port = callbackPort(params.get("redirect_uri") ?? "");
  if (
    params.size !== 10 ||
    new Set(params.keys()).size !== params.size ||
    !token.test(state) ||
    !token.test(params.get("nonce") ?? "") ||
    (params.get("client_id") ?? "") === "" ||
    (params.get("acr_values") ?? "") === "" ||
    params.get("max_age") !== "300" ||
    params.get("scope") !== "openid" ||
    params.get("response_type") !== "code" ||
    port === undefined ||
    params.get("code_challenge_method") !== "S256" ||
    params.get("code_challenge") !== challenge
  ) {
    throw malformed();
  }
  return { url, state, port, expiresAt: started + expiresIn * 1000 };
};

const authenticate = async (rt: Terminal, origin: string) => {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  const { state, code } = await loopbackCode(
    async (address) => {
      rt.tell(adminWarning);
      await rt.openBrowser(address);
    },
    rt.now,
    async (offered) => {
      const started = rt.now();
      const data = await adminPost(rt, origin, "start", {
        redirectUri: offered,
        codeChallenge,
      });
      return authorization(data, codeChallenge, started);
    }
  );
  const data = await adminPost(rt, origin, "complete", {
    state,
    code,
    codeVerifier,
  });
  const grant = requireReply(Grant, data, "complete");
  if ([state, code, codeVerifier, codeChallenge].includes(grant.session)) {
    throw unconfirmed("complete");
  }
  // An admin catalog can contain arbitrary names. Never render a reflected login value.
  return {
    ...grant,
    containsLoginValue: (text: string) =>
      [grant.session, code, state, codeVerifier].some((value) =>
        text.includes(value)
      ),
  };
};

export const withAdmin = async (
  rt: Terminal,
  url: string | undefined,
  action: (admin: AdminSession) => Promise<void> | void
) => {
  const member = url === undefined ? await current(rt, true) : undefined;
  const origin = member?.origin ?? originOf(url);
  const { session, expiresAt, containsLoginValue } = await authenticate(
    rt,
    origin
  );
  if (session === member?.session) {
    throw unconfirmed("complete");
  }
  const checkTime = () => {
    if (rt.now() >= expiresAt) {
      throw new NoticeError("Administrator session expired. Start again.");
    }
  };
  let cleanup: string | undefined;
  try {
    checkTime();
    if (expiresAt > rt.now() + 930_000) {
      throw unconfirmed("complete");
    }
    await action({
      expiresAt,
      containsSecret: (text) =>
        containsLoginValue(text) ||
        (member !== undefined && text.includes(member.session)),
      rebaselineEnrollment: (command) => {
        checkTime();
        const result = runRebaselineChild(command, rt.node, session);
        if (result === "denied") {
          throw new NoticeError(
            "Enrollment rebaseline refused. This attempt did not change the baseline. A refusal may be recorded."
          );
        }
        if (result === "already-verified") {
          throw new NoticeError(
            "Enrollment is already verified. No changes were made."
          );
        }
      },
      post: async (route, body) => {
        checkTime();
        return await adminPost(rt, origin, route, body, session);
      },
    });
  } finally {
    try {
      await adminPost(rt, origin, "logout", {}, session);
    } catch (error) {
      cleanup =
        error instanceof LogoutRefusedError
          ? "Administrator logout refused. This attempt did not revoke the session."
          : "Administrator logout unconfirmed. It may have succeeded.";
      rt.tell(
        `${cleanup} Check the private audit log. Do not repeat the command.`
      );
    }
  }
  if (cleanup !== undefined) {
    throw new NoticeError(`The command completed. ${cleanup}`);
  }
};
