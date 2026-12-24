// The handlers. Reads of the accounts come from what is saved; everything that reaches AWS goes
// through connect, as the sign-in, and for a tool call signed as the chosen role.
import { signIn as connectSignIn } from "connect/contracts";
import * as Effect from "effect/Effect";
import { call, implement, serve } from "iii-effect";

import { current, pick, refresh, target, view } from "./accounts.ts";
import { describeRunScriptLive, runScriptLive } from "./approved.ts";
import { update } from "./choices.ts";
import {
  accountClose,
  applicationsList,
  billingAccess,
  checkAccess,
  consoleOpen,
  download,
  credentialsGet,
  getTasks,
  listAccounts,
  mfaRegister,
  NotPossible,
  onAccountsChanged,
  paymentMethodsChange,
  refreshAccounts,
  rootManage,
  setDefault,
  setProduction,
  signIn as signInLink,
  supportPlan,
  upload,
} from "./contracts.ts";
import { refuseCredentials, withholdText } from "./credentials.ts";
import { listTools, TOOLS } from "./mcp.ts";
import type { NotOffered } from "./refusals.ts";
import { runTool } from "./run.ts";
import { note } from "./send.ts";
import { settings } from "./settings.ts";
import { ChooseTarget, ConnectNotReady, ServiceUnavailable } from "./shapes.ts";
import { signInStateLive, startSignInLive } from "./sign-in.ts";

export const listAccountsLive = implement(listAccounts, ({ account }) =>
  current(account).pipe(
    Effect.flatMap(({ saved, signIn }) => view(signIn.name, saved)),
    Effect.tap((seen) => note({ accounts: seen.accounts.length }))
  )
);

export const refreshAccountsLive = implement(refreshAccounts, ({ account }) =>
  refresh(account).pipe(
    Effect.flatMap(({ saved, signIn }) => view(signIn.name, saved)),
    Effect.tap((seen) => note({ accounts: seen.accounts.length }))
  )
);

export const setDefaultLive = implement(
  setDefault,
  ({ account, aws_account, role }) =>
    Effect.gen(function* settingDefault() {
      if ((aws_account === undefined) !== (role === undefined)) {
        return yield* new ChooseTarget({
          reason:
            "Name both an AWS account and a role, or neither to clear the default.",
        });
      }
      const { saved, signIn } = yield* current(account);
      const { production_words } = yield* settings.get;
      const chosen =
        aws_account === undefined
          ? undefined
          : yield* pick(saved, production_words, { aws_account, role });
      const after = yield* update(signIn, (before) => {
        const { default: _old, ...rest } = before;
        return chosen === undefined
          ? rest
          : {
              ...rest,
              default: {
                account_id: chosen.account.account_id,
                role: chosen.role,
              },
            };
      });
      yield* note({ default: chosen === undefined ? "cleared" : "set" });
      return yield* view(signIn.name, after);
    })
);

export const setProductionLive = implement(
  setProduction,
  ({ account, aws_account_id, production }) =>
    Effect.gen(function* marking() {
      const { saved, signIn } = yield* current(account);
      if (!saved.accounts.some((each) => each.account_id === aws_account_id)) {
        return yield* new ChooseTarget({
          reason: `No AWS account ${aws_account_id} is assigned to this sign-in. Refresh the accounts and pick one.`,
        });
      }
      const after = yield* update(signIn, (before) => ({
        ...before,
        marks: { ...before.marks, [aws_account_id]: production },
      }));
      yield* note({ production });
      return yield* view(signIn.name, after);
    })
);

export const checkAccessLive = implement(
  checkAccess,
  ({ account, aws_account, role }) =>
    Effect.gen(function* checking() {
      const ran = yield* target(account, { aws_account, role });
      const refused = (failure: { readonly message: string }) =>
        Effect.succeed({ ran, text: [failure.message], works: false });
      yield* note({ production: ran.production });
      // A session signed as the role, listing the tools: AWS refusing it (a 403) is the check's
      // answer, not a failure of it. Nothing runs.
      return yield* listTools(ran).pipe(
        Effect.map((tools) => ({
          ran,
          text: [`AWS's MCP server offers ${tools.length} tools to this role.`],
          works: true,
        })),
        Effect.catchTags({ AwsRefused: refused, McpError: refused })
      );
    })
);

export const getTasksLive = implement(
  getTasks,
  ({ account, arguments: args, aws_account, role }) =>
    refuseCredentials(args).pipe(
      Effect.andThen(target(account, { aws_account, role })),
      Effect.flatMap((ran) => runTool(ran, TOOLS.tasks, args))
    )
);

export const signInLive = implement(signInLink, ({ account, method }) =>
  Effect.gen(function* signingIn() {
    if (method === "oauth") {
      yield* note({ refused: "oauth" });
      return yield* new NotPossible({
        capability: "Signing in with AWS's own OAuth sign-in",
        instead:
          "sign in through the IAM Identity Center access portal (method identity_center), or add AWS's MCP server to iii's mcp-client with OAuth, one entry per account and role.",
        reason:
          "an OAuth sign-in to AWS's MCP server is one fixed identity: no account or role can be chosen per call, so neither the picker nor approval of an exact target could work.",
      });
    }
    const link = yield* call(
      connectSignIn,
      account === undefined ? { service: "aws" } : { account, service: "aws" }
    ).pipe(
      Effect.catchTags({
        CallFailed: ({ message }) =>
          Effect.fail(
            new ServiceUnavailable({
              reason: withholdText(`connect did not answer: ${message}`),
              service: "aws",
            })
          ),
        // Only for a service whoever runs the engine declared, which AWS never is: said as connect
        // not being ready, never with connect's words.
        SignInFailed: () =>
          Effect.fail(
            new ConnectNotReady({
              reason: "connect would not make a sign-in link for AWS",
            })
          ),
        UnknownService: () =>
          Effect.fail(
            new ConnectNotReady({
              reason:
                "connect does not know AWS: it has no IAM Identity Center sign-in",
            })
          ),
      })
    );
    return { account: link.account, url: link.url };
  })
);

/** The event: whoever observes it gets what the worker raised. */
export const onAccountsChangedLive = implement(onAccountsChanged, (event) =>
  Effect.succeed(event)
);

/** A refusing function: it says why and does nothing else, whatever connect can do. */
const refuse =
  <R extends NotPossible | NotOffered>(contract: { readonly refusal: R }) =>
  () =>
    note({ refused: contract.refusal.capability }).pipe(
      Effect.andThen(Effect.fail(contract.refusal))
    );

export const consoleOpenLive = implement(consoleOpen, refuse(consoleOpen));
export const credentialsGetLive = implement(
  credentialsGet,
  refuse(credentialsGet)
);
export const mfaRegisterLive = implement(mfaRegister, refuse(mfaRegister));
export const applicationsListLive = implement(
  applicationsList,
  refuse(applicationsList)
);
export const uploadLive = implement(upload, refuse(upload));
export const downloadLive = implement(download, refuse(download));
export const rootManageLive = implement(rootManage, refuse(rootManage));
export const accountCloseLive = implement(accountClose, refuse(accountClose));
export const billingAccessLive = implement(
  billingAccess,
  refuse(billingAccess)
);
export const paymentMethodsChangeLive = implement(
  paymentMethodsChange,
  refuse(paymentMethodsChange)
);
export const supportPlanLive = implement(supportPlan, refuse(supportPlan));

/** Every function of the worker; they need the settings and iii's state. */
export const functions = serve(
  listAccountsLive,
  refreshAccountsLive,
  setDefaultLive,
  setProductionLive,
  checkAccessLive,
  getTasksLive,
  runScriptLive,
  describeRunScriptLive,
  signInLive,
  startSignInLive,
  signInStateLive,
  onAccountsChangedLive,
  consoleOpenLive,
  credentialsGetLive,
  mfaRegisterLive,
  applicationsListLive,
  downloadLive,
  uploadLive,
  rootManageLive,
  accountCloseLive,
  billingAccessLive,
  paymentMethodsChangeLive,
  supportPlanLive
);
