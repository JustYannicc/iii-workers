// A stand-in in Google's place for connect's own service, whose sign-in is written in connect and
// read from nothing a test registers.
import assert from "node:assert/strict";

import { Effect } from "effect";

import { OwnProvider } from "../src/own-services.ts";
import type { Provider } from "./provider.ts";

/** The tools of one service, as connect's table has them for a product. */
interface Listed {
  readonly service: string;
  readonly url: string;
  readonly scopes: readonly string[];
}

export const standingForGoogle = (
  { service }: Provider,
  tools: readonly Listed[]
) => {
  const { auth, identity } = service;
  assert.ok(identity !== undefined);
  const standIn = {
    identity,
    signsIn: {
      ...auth,
      authorization_params: {
        include_granted_scopes: "false",
        prompt: "select_account consent",
      },
    },
    tools,
  };
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, OwnProvider, standIn);
};
