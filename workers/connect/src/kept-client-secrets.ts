// The client secrets connect keeps itself, pasted on the Connections page
// (connect::clients::keep-secret): each under a name of its own, `<SUITE>_CLIENT_SECRET_<16 HEX>`.
// Connect never deletes one: a secret a new app displaced, one a save lost, and one a failed save
// half made stay in the secret store as unreferenced items, until they are removed there.
import { randomBytes } from "node:crypto";

import { clientSecretName } from "./client-secrets.ts";

const RANDOM_BYTES = 8;

/** A fresh name for a suite's client secret pasted on the page: 64 random bits, as hex. */
export const keptName = (suite: string) =>
  `${clientSecretName(suite)}_${randomBytes(RANDOM_BYTES).toString("hex").toUpperCase()}`;
