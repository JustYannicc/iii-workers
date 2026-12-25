/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected Vercel account reports by itself: a deployment that was created, is over, or
// went to production. Ids, states and Vercel's own times only: no address, project name, branch,
// commit or person, since an address alone can name a customer.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

/** `vercel::on-deployment-changed`: one deployment that came one step further. */
export const DeploymentChanged = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Vercel account that sees it.",
  }),
  at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When it was created or got ready, by Vercel's clock (RFC 3339, UTC). Left out for failed, canceled and promoted, whose time Vercel's list does not give.",
    })
  ),
  by_account: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether this account's own user created the deployment, as Vercel says. Left out for promoted, since Vercel does not say who did that, and where it names nobody.",
    })
  ),
  deployment_id: Schema.String.annotate({
    description: "The deployment's id (dpl_…).",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the deployment and how far it had come, which only grows.",
  }),
  kind: Schema.Literals([
    "created",
    "ready",
    "failed",
    "canceled",
    "promoted",
  ]).annotate({
    description:
      "created: Vercel took it in. ready: it is built, which does not say that production serves it. failed: it ended in an error. canceled: somebody stopped it, or Vercel skipped the build. promoted: production is served by it, by itself after its build, when somebody promoted it, or at the end of a rolling release. A deployment Vercel blocks is created and nothing more while it stays blocked.",
  }),
  project_id: Schema.optionalKey(
    Schema.String.annotate({
      description: "Its project's id (prj_…). Left out if Vercel gave none.",
    })
  ),
  target: Schema.Literals(["production", "preview", "custom"]).annotate({
    description:
      "The environment it is for. custom is an environment of the project's own, not named here.",
  }),
  team: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The id of its team (team_…), for the team argument of the worker's functions. Left out for a personal account that is no team.",
    })
  ),
});
export type DeploymentChanged = typeof DeploymentChanged.Type;

// An event of iii's kind: only this worker calls it, others observe it. Vercel's webhooks need an
// address Vercel can reach, so the worker asks, while something observes.
export const deploymentChanged = defineFunction({
  description:
    "Called by vercel once when a deployment is created, once when it is ready, failed or canceled, and once when it is promoted to production, in every team of a connected account. Observe it and filter on input.kind, input.target and input.account. Only vercel calls it. Read it with `vercel::deployments::get` { deployment: deployment_id, team, account }.",
  id: "vercel::on-deployment-changed",
  input: DeploymentChanged,
  output: DeploymentChanged,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("vercel");
