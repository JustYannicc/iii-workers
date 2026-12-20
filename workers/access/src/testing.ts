// Disposable HTTPS issuer for integration tests. Trust caFile only in the test process.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Schema } from "effect";
import type { Generation } from "iii-effect-adapters/generation";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWTPayload } from "jose";

import { secret } from "./keys.ts";
import { challengeHeader, proofFor } from "./ready.ts";

export { challengeHeader, proofFor } from "./ready.ts";

export const respondReady = (
  request: IncomingMessage,
  response: ServerResponse,
  expected: Generation
) => {
  const challenges = request.headersDistinct[challengeHeader];
  const port = request.socket.localPort;
  const proof =
    request.method === "GET" &&
    request.url === "/internal/ready" &&
    port !== undefined &&
    challenges?.length === 1 &&
    request.headers.authorization === undefined &&
    request.headers.cookie === undefined
      ? proofFor(expected, port, challenges[0] ?? "")
      : undefined;
  response.writeHead(proof === undefined ? 503 : 200, {
    "cache-control": "no-store",
    "content-type": "application/json",
  });
  response.end(
    JSON.stringify(
      proof === undefined ? { ready: false } : { ready: true, proof }
    )
  );
};

interface Grant {
  userCode: string;
  nonce: string;
  claims?: JWTPayload;
}
interface CodeGrant {
  nonce: string;
  challenge: string;
  redirect: string;
  claims: JWTPayload;
}
export const issuer = async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "device-test-"));
  const caFile = path.join(folder, "ca.pem");
  const key = path.join(folder, "key.pem");
  const config = path.join(folder, "openssl.cnf");
  writeFileSync(
    config,
    "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=v3\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n"
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      caFile,
      "-config",
      config,
    ],
    {
      stdio: ["pipe", "ignore", "pipe"],
    }
  );
  const pair = await generateKeyPair("ES256");
  const jwk = await exportJWK(pair.publicKey);
  const alternate = await generateKeyPair("ES256");
  const grants = new Map<string, Grant>();
  const codes = new Map<string, CodeGrant>();
  const clientId = "device-test";
  const acr = "mfa";
  const server = createServer({
    key: readFileSync(key),
    cert: readFileSync(caFile),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Schema.is(Schema.String)(address)) {
    throw new Error("Missing test address");
  }
  const origin = `https://127.0.0.1:${address.port}`;
  const issue = async (grant: Grant) => {
    const now = Math.floor(Date.now() / 1000);
    return await new SignJWT({
      iss: origin,
      aud: clientId,
      exp: now + 300,
      iat: now,
      auth_time: now,
      acr,
      nonce: grant.nonce,
      ...grant.claims,
    })
      .setProtectedHeader({ alg: "ES256", kid: "test" })
      .sign(pair.privateKey);
  };
  let unavailable = false;
  const respond = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/other") {
      res.end(
        JSON.stringify({
          keys: [
            {
              ...(await exportJWK(alternate.publicKey)),
              kid: "test",
              alg: "ES256",
            },
          ],
        })
      );
      return;
    }
    if (req.url === "/keys") {
      if (unavailable) {
        res.writeHead(503);
        res.end();
        return;
      }
      res.end(
        JSON.stringify({ keys: [{ ...jwk, kid: "test", alg: "ES256" }] })
      );
      return;
    }
    const fields = new URLSearchParams(await text(req));
    if (req.url === "/device") {
      const code = secret();
      const userCode = secret().slice(0, 10).replaceAll("_", "-");
      grants.set(code, { userCode, nonce: fields.get("nonce") ?? "" });
      res.end(
        JSON.stringify({
          device_code: code,
          user_code: userCode,
          verification_uri: `${origin}/login`,
          interval: 1,
          expires_in: 300,
        })
      );
      return;
    }
    if (fields.get("grant_type") === "authorization_code") {
      // Checks PKCE and the redirect the way an issuer does, then spends the code.
      const entry = codes.get(fields.get("code") ?? "");
      codes.delete(fields.get("code") ?? "");
      const verifier = fields.get("code_verifier") ?? "";
      if (
        !entry ||
        fields.get("client_id") !== clientId ||
        fields.get("redirect_uri") !== entry.redirect ||
        createHash("sha256").update(verifier).digest("base64url") !==
          entry.challenge
      ) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      res.end(
        JSON.stringify({
          id_token: await issue({
            userCode: "",
            nonce: entry.nonce,
            claims: entry.claims,
          }),
        })
      );
      return;
    }
    const code = fields.get("device_code") ?? "";
    const grant = grants.get(code);
    if (!grant?.claims) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: "authorization_pending" }));
      return;
    }
    grants.delete(code);
    res.end(JSON.stringify({ id_token: await issue(grant) }));
  };
  let requests = 0;
  server.on("request", (req, res) => {
    requests += 1;
    respond(req, res).catch(() => res.destroy());
  });
  return {
    oidc: {
      issuer: origin,
      clientId,
      acr,
      deviceEndpoint: `${origin}/device`,
      authorizationEndpoint: `${origin}/authorize`,
      tokenEndpoint: `${origin}/token`,
      jwksUri: `${origin}/keys`,
      verificationOrigin: origin,
    },
    caFile,
    requests: () => requests,
    setUnavailable: (value: boolean) => {
      unavailable = value;
    },
    otherJwksUri: `${origin}/other`,
    // Stands in for the person approving in a browser: returns the code the
    // issuer would send to the loopback redirect named in the URL.
    authorize: (url: string, subject: string, claims: JWTPayload = {}) => {
      const params = new URL(url).searchParams;
      const code = secret();
      codes.set(code, {
        nonce: params.get("nonce") ?? "",
        challenge: params.get("code_challenge") ?? "",
        redirect: params.get("redirect_uri") ?? "",
        claims: { sub: subject, ...claims },
      });
      return { code, state: params.get("state") ?? "" };
    },
    approve: (userCode: string, subject: string, claims: JWTPayload = {}) => {
      const grant = [...grants.values()].find(
        (entry) => entry.userCode === userCode
      );
      if (!grant) {
        throw new Error("Missing grant");
      }
      grant.claims = { sub: subject, ...claims };
    },
    close: () => {
      server.close();
      server.closeAllConnections();
      rmSync(folder, { recursive: true, force: true });
    },
  };
};
