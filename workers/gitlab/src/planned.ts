// The functions that refuse: NotOffered names why and the route planned; NotPossible says why no
// route will do it for an agent, and where the person does it.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  changePassword,
  createToken,
  NotPossible,
  signIn,
  twoFactor,
  jobTerminal,
  NotOffered,
  watchProject,
} from "./contracts.ts";
import type { Failure, Impossible, Plan, Refusal } from "./contracts.ts";
import { note } from "./service.ts";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, typeof Refusal.Type> & { readonly plan: Plan }
) =>
  implement(contract, () =>
    note({ refused: contract.plan.capability }).pipe(
      Effect.andThen(Effect.fail(new NotOffered(contract.plan)))
    )
  );

export const watchProjectLive = refuse(watchProject);
export const jobTerminalLive = refuse(jobTerminal);
export const createTokenLive = refuse(createToken);

const notPossible = <I, O>(
  contract: FunctionSpec<I, O, NotPossible | typeof Failure.Type> & {
    readonly why: Impossible;
  }
) =>
  implement(contract, () =>
    note({ refused: contract.why.capability }).pipe(
      Effect.andThen(Effect.fail(new NotPossible(contract.why)))
    )
  );

export const changePasswordLive = notPossible(changePassword);
export const twoFactorLive = notPossible(twoFactor);
export const signInLive = notPossible(signIn);
