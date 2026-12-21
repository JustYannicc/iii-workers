import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { URLSearchParams } from "node:url";

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
const key = createPrivateKey(readFileSync(cfg.key));
const jwk = {
  ...createPublicKey(key).export({ format: "jwk" }),
  kid: "managed-proof",
  alg: "ES256",
  use: "sig",
};
const devices = new Map();
const codes = new Map();
const b64 = (value) =>
  Buffer.from(
    typeof value === "string" ? value : JSON.stringify(value)
  ).toString("base64url");
const jwt = (nonce) => {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "ES256", kid: "managed-proof", typ: "JWT" });
  const body = b64({
    iss: cfg.origin,
    aud: cfg.clientId,
    iat: now,
    exp: now + 300,
    auth_time: now,
    acr: cfg.acr,
    nonce,
    sub: "proof-member",
  });
  const input = `${head}.${body}`;
  const signature = sign("sha256", Buffer.from(input), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${input}.${signature}`;
};
const send = (res, status, body) => {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "cache-control": "no-store",
    connection: "close",
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
};
const form = async (req) =>
  new URLSearchParams(
    await new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (part) => chunks.push(part));
      req.on("end", () => resolve(Buffer.concat(chunks).toString()));
      req.on("error", reject);
    })
  );
const server = createServer(
  { key: readFileSync(cfg.tlsKey), cert: readFileSync(cfg.cert) },
  async (req, res) => {
    try {
      if (req.url === "/healthz") return send(res, 200, { ready: true });
      if (req.url === "/keys") return send(res, 200, { keys: [jwk] });
      if (req.url === "/device" && req.method === "POST") {
        const fields = await form(req);
        if (fields.get("client_id") !== cfg.clientId)
          return send(res, 400, { error: "invalid_client" });
        const deviceCode = b64(cryptoRandom());
        const userCode = "PROOF-USER-1";
        const nonce = fields.get("nonce") ?? "";
        devices.set(deviceCode, { nonce });
        return send(res, 200, {
          device_code: deviceCode,
          user_code: userCode,
          verification_uri: `${cfg.origin}/login`,
          expires_in: 120,
          interval: 1,
        });
      }
      if (req.url?.startsWith("/authorize?") && req.method === "GET") {
        const u = new URL(req.url, cfg.origin);
        const p = u.searchParams;
        if (
          p.get("client_id") !== cfg.clientId ||
          p.get("response_type") !== "code" ||
          p.get("code_challenge_method") !== "S256"
        )
          return send(res, 400, { error: "invalid_request" });
        const code = b64(cryptoRandom());
        codes.set(code, {
          nonce: p.get("nonce"),
          challenge: p.get("code_challenge"),
          redirect: p.get("redirect_uri"),
          clientId: p.get("client_id"),
        });
        return send(res, 200, { code, state: p.get("state") });
      }
      if (req.url === "/token" && req.method === "POST") {
        const p = await form(req);
        if (p.get("client_id") !== cfg.clientId)
          return send(res, 400, { error: "invalid_client" });
        if (
          p.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code"
        ) {
          const item = devices.get(p.get("device_code"));
          if (!item) return send(res, 400, { error: "expired_token" });
          devices.delete(p.get("device_code"));
          return send(res, 200, { id_token: jwt(item.nonce) });
        }
        if (p.get("grant_type") === "authorization_code") {
          const item = codes.get(p.get("code"));
          codes.delete(p.get("code"));
          const challenge = Buffer.from(
            requireHash(p.get("code_verifier"))
          ).toString("base64url");
          if (
            !item ||
            item.redirect !== p.get("redirect_uri") ||
            item.clientId !== p.get("client_id") ||
            item.challenge !== challenge
          )
            return send(res, 400, { error: "invalid_grant" });
          return send(res, 200, { id_token: jwt(item.nonce) });
        }
        return send(res, 400, { error: "unsupported_grant_type" });
      }
      return send(res, 404, { error: "not_found" });
    } catch {
      return send(res, 500, { error: "issuer_error" });
    }
  }
);
import { createHash, randomBytes } from "node:crypto";
function cryptoRandom() {
  return randomBytes(32);
}
function requireHash(value) {
  if (typeof value !== "string") return "";
  return createHash("sha256").update(value).digest();
}
server.listen(cfg.port, cfg.bind);
