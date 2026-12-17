import { homedir } from "node:os";

import { catalog } from "./catalog.ts";
import { drain, settings } from "./local.ts";

export const preview = () =>
  catalog.map(({ connector, action }) => ({ connector, action }));

export const upload = async (origin: string, key: string, home = homedir()) => {
  try {
    const config = settings(home);
    if (!config || config.origin !== origin || !key) {
      return "unavailable";
    }
    const body = drain(config.path, Date.now());
    if (body.length === 0) {
      return "empty";
    }
    const response = await fetch(`${origin}/access/v1/tools`, {
      body: JSON.stringify(body),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status === 204 ? "sent" : "unavailable";
  } catch {
    return "unavailable";
  }
};
