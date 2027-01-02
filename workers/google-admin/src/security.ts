// A user's sign-in security: the apps they let in, app-specific passwords, backup verification
// codes and two-step verification.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/tokens, …/asps,
// …/verificationCodes and …/twoStepVerification
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, asks, never, now, showsWhole } from "./asks.ts";
import {
  deleteAspLine,
  deleteTokenLine,
  invalidateCodesLine,
} from "./lines/people.ts";
import { refusedLine } from "./lines/said.ts";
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
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead, onUser, theUser } from "./there.ts";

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
  title: "List apps a user lets in",
  ...reads,
  description:
    "Lists the apps a user has let into their account, with the scopes each holds.",
  error: Failure,
  id: "google-admin::tokens::list",
  input: Schema.Struct({ account, user: Key }),
  output: Schema.Struct({ tokens: Schema.Array(Token) }),
});

export const getToken = defineFunction({
  title: "Show an app a user lets in",
  ...reads,
  description: "Reads one app's access to a user's account.",
  error: Failure,
  id: "google-admin::tokens::get",
  input: Schema.Struct({ account, client_id: ClientId, user: Key }),
  output: Token,
});

export const deleteToken = defineFunction({
  title: "Take away an app's access",
  ...asks(
    "google-admin::tokens::delete",
    "Revokes one app's access to a user's account, until they allow it again."
  ),
  input: Schema.Struct({
    account,
    app_now: now("The app's name: displayText in google-admin::tokens::get,"),
    client_id: ClientId,
    ...onUser,
  }).check(showsWhole(deleteTokenLine)),
  output: Done,
});
export const describeDeleteToken = describeContract(deleteToken);

export const listAsps = defineFunction({
  title: "List a user's app passwords",
  ...reads,
  description:
    "Lists a user's app-specific passwords (not the passwords themselves).",
  error: Failure,
  id: "google-admin::asps::list",
  input: Schema.Struct({ account, user: Key }),
  output: Schema.Struct({ asps: Schema.Array(Asp) }),
});

export const getAsp = defineFunction({
  title: "Show a user's app password",
  ...reads,
  description: "Reads one of a user's app-specific passwords.",
  error: Failure,
  id: "google-admin::asps::get",
  input: Schema.Struct({ account, code_id: Schema.Int, user: Key }),
  output: Asp,
});

export const deleteAsp = defineFunction({
  title: "Revoke a user's app password",
  ...asks(
    "google-admin::asps::delete",
    "Revokes one of a user's app-specific passwords: what signs in with it stops working."
  ),
  input: Schema.Struct({
    account,
    code_id: Schema.Int,
    ...onUser,
    password_name_now: now(
      "What the user called it: name in google-admin::asps::get,"
    ),
  }).check(showsWhole(deleteAspLine)),
  output: Done,
});
export const describeDeleteAsp = describeContract(deleteAsp);

export const listVerificationCodes = defineFunction({
  title: "List a user's backup codes",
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
  title: "Make new backup codes for a user",
  ...administers("google-admin::verification-codes::generate", {
    capability: "new codes that sign in as somebody else",
    does: "Makes a new set of backup verification codes for a user; the old ones stop working.",
    instead: "Directory > Users > the user > Security",
  }),
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});
export const describeGenerateVerificationCodes = describeContract(
  generateVerificationCodes
);

export const invalidateVerificationCodes = defineFunction({
  title: "Cancel a user's backup codes",
  ...asks(
    "google-admin::verification-codes::invalidate",
    "Makes every backup verification code of a user stop working for good, such as when somebody else may have seen them. The user can no longer sign in with one either, and needs new ones."
  ),
  input: Schema.Struct({ account, ...onUser }).check(
    showsWhole(invalidateCodesLine)
  ),
  output: Done,
});
export const describeInvalidateVerificationCodes = describeContract(
  invalidateVerificationCodes
);

export const turnOffTwoStep = defineFunction({
  title: "Turn off a user's two-step verification",
  ...administers("google-admin::two-step-verification::turn-off", {
    capability: "making somebody else's account easier to open",
    does: "Turns off two-step verification for a user, such as one who lost their phone.",
    instead: "Directory > Users > the user > Security",
  }),
  input: Schema.Struct({ account, user: Key }),
  output: Done,
});
export const describeTurnOffTwoStep = describeContract(turnOffTwoStep);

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
    Effect.gen(function* revoke() {
      yield* requirePersonApproval(deleteToken);
      yield* takesAll(deleteToken, input);
      const { found } = yield* theUser(input);
      const where = of(found.id, "tokens/{client_id}", {
        client_id: input.client_id,
      });
      yield* asRead(
        "app",
        { account: input.account, ...where },
        Token,
        ({ clientId, displayText }) =>
          clientId === input.client_id &&
          (displayText ?? null) === input.app_now
      );
      return yield* act({ account: input.account, method: "DELETE", ...where });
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
    Effect.gen(function* revoke() {
      yield* requirePersonApproval(deleteAsp);
      yield* takesAll(deleteAsp, input);
      const { found } = yield* theUser(input);
      const where = of(found.id, "asps/{code_id}", { code_id: input.code_id });
      yield* asRead(
        "app password",
        { account: input.account, ...where },
        Asp,
        ({ codeId, name }) =>
          codeId === input.code_id && (name ?? null) === input.password_name_now
      );
      return yield* act({ account: input.account, method: "DELETE", ...where });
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
  implement(
    generateVerificationCodes,
    refusing(generateVerificationCodes, () => never(generateVerificationCodes))
  ),
  implement(invalidateVerificationCodes, (input) =>
    Effect.gen(function* invalidate() {
      yield* requirePersonApproval(invalidateVerificationCodes);
      yield* takesAll(invalidateVerificationCodes, input);
      const { found } = yield* theUser(input);
      return yield* act({
        account: input.account,
        ...of(found.id, "verificationCodes/invalidate"),
      });
    })
  ),
  implement(
    turnOffTwoStep,
    refusing(turnOffTwoStep, () => never(turnOffTwoStep))
  ),
  describing(describeDeleteToken, deleteTokenLine),
  describing(describeDeleteAsp, deleteAspLine),
  describing(
    describeGenerateVerificationCodes,
    refusedLine("Make new codes that sign in as somebody")
  ),
  describing(describeInvalidateVerificationCodes, invalidateCodesLine),
  describing(
    describeTurnOffTwoStep,
    refusedLine("Turn off somebody's two-step verification")
  )
);
