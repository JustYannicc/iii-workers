// A contract as one that takes any JSON, so that calls of several functions stand in one list; the
// worker still checks each against its own.
import type { Given } from "atlassian";
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

type Contract = FunctionSpec<Given, unknown, unknown>;

export const taking = <I, O, E>({
  guarding: _guarding,
  ...contract
}: FunctionSpec<I, O, E>): Contract => ({
  ...contract,
  input: Schema.JsonObject,
  json: { ...contract.json, input: Schema.JsonObject },
});
