// A user's sign-in security: the apps they let in, app-specific passwords, backup verification
// codes and two-step verification.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/tokens, …/asps,
// …/verificationCodes and …/twoStepVerification
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  all,
  ask,
  DIRECTORY,
  Done,
  Failure,
  Key,
  reads,
  Segment,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

export const Token = Schema.Struct({
  anonymous: Schema.optionalKey(Schema.Boolean),
  clientId: Schema.String,
  displayText: Schema.optionalKey(Schema.String),
  nativeApp: Schema.optionalKey(Schema.Boolean),
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const Asp = Schema.Struct({
  codeId: Schema.Int,
  creationTime: Schema.optionalKey(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  lastTimeUsed: Schema.optionalKey(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  name: Schema.optionalKey(Schema.String),
});

const VerificationCode = Schema.Struct({ verificationCode: Schema.String });

const ClientId = Segment.annotate({
  description: "The app's OAuth client id, as tokens::list gives.",
});

export const listTokens = defineFunction({
  ...reads,
  description:
    "Lists the apps a user has let into their account, with the scopes each holds.",
  error: Failure,
  id: "google-admin::tokens::list",
  input: Schema.Struct({ account, user: Key }),
  output: Schema.Struct({ tokens: Schema.Array(Token) }),
});

export const getToken = defineFunction({
  ...reads,
  description: "Reads one app's access to a user's account.",
  error: Failure,
  id: "google-admin::tokens::get",
  input: Schema.Struct({ account, client_id: ClientId, user: Key }),
  output: Token,
});

export const deleteToken = defineFunction({
  ...writes,
  description: "Revokes one app's access to a user's account.",
  error: Failure,
  id: "google-admin::tokens::delete",
  input: Schema.Struct({ account, client_id: ClientId, user: Key }),
  output: Done,
});

export const listAsps = defineFunction({
  ...reads,
  description:
    "Lists a user's app-specific passwords (not the passwords themselves).",
  error: Failure,
  id: "google-admin::asps::list",
  input: Schema.Struct({ account, user: Key }),
  output: Schema.Struct({ asps: Schema.Array(Asp) }),
});

export const getAsp = defineFunction({
  ...reads,
  description: "Reads one of a user's app-specific passwords.",
  error: Failure,
  id: "google-admin::asps::get",
  input: Schema.Struct({ account, code_id: Schema.Int, user: Key }),
  output: Asp,
});

export const deleteAsp = defineFunction({
  ...writes,
  description: "Revokes one of a user's app-specific passwords.",
  error: Failure,
  id: "google-admin::asps::delete",
  input: Schema.Struct({ account, code_id: Schema.Int, user: Key }),
  output: Done,
});

export const listVerificationCodes = defineFunction({
  ...reads,
  description:
    "Lists a user's unused backup verification codes: each signs them in once in place of a second step. The codes are credentials: this is for an administrator handing them to a user who is locked out, never for an agent, and agent-guard denies it to agents.",
  error: Failure,
  id: "google-admin::verification-codes::list",
  input: Schema.Struct({ account, user: Key }),
  returnsCredential:
    "An administrator handing backup codes to a user who is locked out: each code signs the user in.",
  output: Schema.Struct({ codes: Schema.Array(Schema.String) }),
});

export const generateVerificationCodes = defineFunction({
  ...writes,
  description:
    "Makes a new set of backup verification codes for a user; the old ones stop working.",
  error: Failure,
  id: "google-admin::verification-codes::generate",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

export const invalidateVerificationCodes = defineFunction({
  ...writes,
  description: "Makes every backup verification code of a user stop working.",
  error: Failure,
  id: "google-admin::verification-codes::invalidate",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

export const turnOffTwoStep = defineFunction({
  ...writes,
  description:
    "Turns off two-step verification for a user, such as one who lost their phone.",
  error: Failure,
  id: "google-admin::two-step-verification::turn-off",
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});

/** Under a user: `part` a template, its values in `params`. */
const of = (
  user: string,
  part: string,
  params: Readonly<Record<string, string | number>> = {}
): Where => ({
  params: { ...params, user },
  path: `${DIRECTORY}/users/{user}/${part}`,
});
const Items = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ items: Schema.optionalKey(Schema.Array(item)) });

export const security = serve(
  implement(listTokens, (input) =>
    ask(
      { account: input.account, ...of(input.user, "tokens") },
      Items(Token)
    ).pipe(Effect.flatMap((answer) => all("tokens", answer.items)))
  ),
  implement(getToken, (input) =>
    ask(
      {
        account: input.account,
        ...of(input.user, "tokens/{client_id}", { client_id: input.client_id }),
      },
      Token
    )
  ),
  implement(deleteToken, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      ...of(input.user, "tokens/{client_id}", { client_id: input.client_id }),
    })
  ),
  implement(listAsps, (input) =>
    ask({ account: input.account, ...of(input.user, "asps") }, Items(Asp)).pipe(
      Effect.flatMap((answer) => all("asps", answer.items))
    )
  ),
  implement(getAsp, (input) =>
    ask(
      {
        account: input.account,
        ...of(input.user, "asps/{code_id}", { code_id: input.code_id }),
      },
      Asp
    )
  ),
  implement(deleteAsp, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      ...of(input.user, "asps/{code_id}", { code_id: input.code_id }),
    })
  ),
  implement(listVerificationCodes, (input) =>
    ask(
      { account: input.account, ...of(input.user, "verificationCodes") },
      Items(VerificationCode)
    ).pipe(
      Effect.flatMap((answer) =>
        all(
          "codes",
          answer.items?.map((each) => each.verificationCode)
        )
      )
    )
  ),
  implement(generateVerificationCodes, (input) =>
    act({
      account: input.account,
      ...of(input.user, "verificationCodes/generate"),
    })
  ),
  implement(invalidateVerificationCodes, (input) =>
    act({
      account: input.account,
      ...of(input.user, "verificationCodes/invalidate"),
    })
  ),
  implement(turnOffTwoStep, (input) =>
    act({
      account: input.account,
      ...of(input.user, "twoStepVerification/turnOff"),
    })
  )
);
