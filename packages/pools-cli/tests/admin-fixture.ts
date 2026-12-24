import { createHash, randomBytes } from "node:crypto";

import { Schema } from "effect";

import { adminWarning } from "../src/admin-session.ts";
import type { OpenBrowser } from "../src/admin.ts";
import type { Terminal } from "../src/cli.ts";
import { fixture } from "./fixture.ts";

const secret = () => randomBytes(32).toString("base64url");
const begin = Schema.decodeUnknownSync(
  Schema.Struct({ redirectUri: Schema.String, codeChallenge: Schema.String })
);
const complete = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.String,
    code: Schema.String,
    codeVerifier: Schema.String,
  })
);

export const adminFixture = (
  options: {
    transform?: (url: URL) => void;
    // The port a pool fixes in its Access policy, whatever the command offers.
    fixedPort?: number;
    startReply?: Response;
    completeReply?: Response;
    lifetime?: number;
    reflect?: "code" | "state" | "codeVerifier" | "session";
  } = {}
) => {
  const member = fixture();
  const adminRequests: Request[] = [];
  const launchTargets: string[] = [];
  const warnings: string[] = [];
  const secrets: string[] = [];
  const sessions: string[] = [];
  const errors: Response[] = [];
  let active = secret();
  let state = secret();
  let code = secret();
  let challenge = "";
  let authorization = "";
  const start = async (req: Request) => {
    const { redirectUri, codeChallenge } = begin(await req.json());
    state = secret();
    code = secret();
    challenge = codeChallenge;
    const params = new URLSearchParams({
      state,
      nonce: secret(),
      redirect_uri: redirectUri,
      response_type: "code",
      client_id: "test-app",
      scope: "openid",
      max_age: "300",
      acr_values: "mfa",
      code_challenge_method: "S256",
      code_challenge: challenge,
    });
    const redirect = new URL(
      `https://issuer.example.org/oauth?${params.toString()}`
    );
    if (options.fixedPort !== undefined) {
      redirect.searchParams.set(
        "redirect_uri",
        `http://127.0.0.1:${options.fixedPort}/callback`
      );
    }
    options.transform?.(redirect);
    authorization = redirect.href;
    secrets.push(state, code, authorization);
    return (
      options.startReply ??
      Response.json({ url: authorization, expiresIn: options.lifetime ?? 600 })
    );
  };
  const redeem = async (req: Request) => {
    const value = complete(await req.json());
    const hash = createHash("sha256")
      .update(value.codeVerifier)
      .digest("base64url");
    secrets.push(value.codeVerifier);
    if (hash !== challenge || value.state !== state || value.code !== code) {
      return Response.json({ error: "access_denied" }, { status: 400 });
    }
    if (options.completeReply) {
      return options.completeReply;
    }
    active = secret();
    if (options.reflect) {
      const reflected = { ...value, session: active }[options.reflect];
      member.replies.push(
        Response.json({
          revision: 1,
          models: [
            { provider: "test", model: `test-${reflected}`, enabled: true },
          ],
        })
      );
    }
    sessions.push(active);
    secrets.push(active);
    return Response.json({
      session: active,
      expiresAt: member.rt.now() + 900_000,
    });
  };
  const request: Terminal["request"] = async (url, init) => {
    const req = new Request(url, init);
    const path = new URL(req.url).pathname;
    if (
      path === "/access/v1/admin/start" ||
      path === "/access/v1/admin/complete"
    ) {
      adminRequests.push(req.clone());
      if (req.headers.has("authorization")) {
        throw new Error("Unexpected bearer");
      }
      return path.endsWith("/start") ? await start(req) : await redeem(req);
    }
    if (req.headers.get("authorization") !== `Bearer ${active}`) {
      throw new Error("Wrong administrator session");
    }
    if (path === "/access/v1/logout") {
      adminRequests.push(req);
      return errors.shift() ?? Response.json({ revoked: true });
    }
    return await member.rt.request(url, init);
  };
  const redirect = async (address: string) => {
    launchTargets.push(address);
    const landing = await fetch(address, { redirect: "manual" });
    const location = landing.headers.get("location");
    if (landing.status !== 302 || location !== authorization) {
      throw new Error("Unexpected authorization redirect");
    }
    const params = new URL(location).searchParams;
    const target = new URL(params.get("redirect_uri") ?? "");
    target.search = new URLSearchParams({ state, code }).toString();
    return target;
  };
  const browser = (
    provider: OpenBrowser = member.rt.openBrowser
  ): Terminal => ({
    ...member.rt,
    request,
    tell: (message) => {
      if (message === adminWarning) {
        warnings.push(message);
      } else {
        member.rt.tell(message);
      }
    },
    openBrowser: async (address) => {
      if (!address.startsWith("http://127.0.0.1:")) {
        await provider(address);
        return;
      }
      const callback = await redirect(address);
      const res = await fetch(callback);
      await res.text();
    },
  });
  return {
    ...member,
    rt: browser(),
    browser,
    redirect,
    adminRequests,
    launchTargets,
    secrets,
    warnings,
    sessions,
    errors,
  };
};
