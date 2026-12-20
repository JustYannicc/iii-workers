import { Buffer } from "node:buffer";

import type { OAuthService } from "../src/contracts.ts";

export const issuer = "accounts.example.com";
export const clientId = "example-client";
export const endpoint = "https://accounts.example.com/token";
export const identity = {
  from: "id_token",
  id: "sub",
  issuer: ["accounts.example.org", issuer],
  name: "email",
} as const;
export const service: OAuthService = {
  api: { base_url: "https://api.example.com" },
  auth: {
    authorization_endpoint: "https://accounts.example.com/authorize",
    client: { type: "operator" },
    issuer: "https://accounts.example.com",
    scopes: ["openid", "email"],
    token_endpoint: endpoint,
    type: "oauth2",
  },
  id: "tasks",
  identity,
  name: "Tasks",
};

type Fields = Readonly<Record<string, string | number | readonly string[]>>;
const encoded = (value: Fields) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
export const jwt = (changes: Fields = {}) =>
  [
    encoded({ alg: "RS256" }),
    encoded({
      aud: clientId,
      email: "person@example.com",
      exp: 4_102_444_800,
      iss: issuer,
      private: "never-keep-this-claim",
      sub: "user-42",
      ...changes,
    }),
    "c2ln",
  ].join(".");
