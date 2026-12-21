import { fstatSync, readFileSync } from "node:fs";

import { Schema } from "effect";

import { rebaseline } from "../../../access/src/rebaseline.ts";
import { SettingsSchema } from "../../../access/src/trust.ts";
import { databaseAddress, privateFile } from "./address.ts";

// Only the setup process reads this pipe. No session file or CLI option.
export const enrollmentSetup = () => {
  const input = fstatSync(0);
  const pool = process.env.POOL_NAME;
  if (
    !(input.isFIFO() || input.isSocket()) ||
    pool === undefined ||
    pool.trim() === ""
  ) {
    throw new Error("Expected an administrator session pipe and pool name");
  }
  const session = readFileSync(0, "utf-8");
  if (!/^[\w-]{43}$/u.test(session)) {
    throw new Error("Invalid administrator session");
  }
  const config: unknown = JSON.parse(
    privateFile(process.env.ACCESS_CONFIG_FILE, 1_048_576)
  );
  if (!Schema.is(SettingsSchema)(config)) {
    throw new Error("Invalid Access configuration");
  }
  return {
    url: databaseAddress(config.databaseUrl),
    operation: rebaseline(pool, config.policy, session),
  };
};
