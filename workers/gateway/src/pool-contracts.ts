import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

// Only the mode travels through the console's shared engine client. The gateway
// checks the operator session separately on every private request.
export const poolMode = defineFunction({
  callers: "app",
  description: "Which Models page this gateway serves.",
  id: "gateway::pool::mode",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({ mode: Schema.Literals(["personal", "team"]) }),
  readOnly: true,
});

export const positive = Schema.Int.check(Schema.isGreaterThan(0));
export const httpsUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && !url.username && !url.password;
  })
);

export const Challenge = Schema.Struct({
  expiresIn: positive,
  interval: positive,
  userCode: Schema.NonEmptyString,
  verificationUri: httpsUrl,
});
export const Session = Schema.Struct({
  admin: Schema.Boolean,
  expiresAt: positive,
});
export const Poll = Schema.Union([
  Session,
  Schema.Struct({
    pending: Schema.Literals(["authorization_pending", "slow_down"]),
  }),
]);
