// What both test files share: the functions on a test worker with connect standing in and the
// small SimpleLogin behind it, and a check that a call succeeded.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { StandInOptions } from "connect/testing";
import { Result } from "effect";

import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { fakeSimpleLogin } from "./fake.ts";

export const standIn = (options: Pick<StandInOptions, "onEvent"> = {}) => {
  const fake = fakeSimpleLogin();
  return {
    ...withConnect(functions, fake.answer, {
      ...options,
      service: service.service,
    }),
    fake,
  };
};

export const success = <A, E>(result: Result.Result<A, E>): A => {
  assert.ok(Result.isSuccess(result), JSON.stringify(result));
  return result.success;
};
