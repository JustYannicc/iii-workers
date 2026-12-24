// The functions that refuse: NotOffered names why and the route planned; NotPossible says why no
// route will do it for an agent, and where the person does it.
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  changePassword,
  createToken,
  jobTerminal,
  NotOffered,
  NotPossible,
  PASSWORD,
  SIGN_IN,
  signIn,
  TERMINAL_PLAN,
  TOKEN_PLAN,
  TWO_FACTOR,
  twoFactor,
  WATCH_PLAN,
  watchProject,
} from "./contracts.ts";

export const watchProjectLive = implement(
  watchProject,
  refusing(watchProject, () => new NotOffered(WATCH_PLAN))
);
export const jobTerminalLive = implement(
  jobTerminal,
  refusing(jobTerminal, () => new NotOffered(TERMINAL_PLAN))
);
export const createTokenLive = implement(
  createToken,
  refusing(createToken, () => new NotOffered(TOKEN_PLAN))
);
export const changePasswordLive = implement(
  changePassword,
  refusing(changePassword, () => new NotPossible(PASSWORD))
);
export const twoFactorLive = implement(
  twoFactor,
  refusing(twoFactor, () => new NotPossible(TWO_FACTOR))
);
export const signInLive = implement(
  signIn,
  refusing(signIn, () => new NotPossible(SIGN_IN))
);
