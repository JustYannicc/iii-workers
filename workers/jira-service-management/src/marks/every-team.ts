// What reaches every team, or everybody at every desk, and still fits a line: a policy, a
// maintenance or an escalation of the whole site, a role given to somebody, an organisation or a
// customer who loses the portal. The line begins with whom it reaches. What no line can say is in
// everyone.ts, and always refuses. What follows is from Atlassian's own pages on alert policies,
// maintenance, custom roles, organisations and portal-only customers.
import { listAt, whole } from "atlassian";
import type { LineOf } from "atlassian";

import { changesNothing, lacks, notNumbers } from "../lacks.ts";
import { organizationName } from "../names/desk.ts";
import {
  maintenanceName,
  placeNow,
  roleName,
  roleRights,
  sitePolicyName,
  switchedNow,
  theirNames,
} from "../names/ops.ts";
import { asks } from "../names/reads.ts";
import {
  becomes,
  dropsAll,
  nowUnclear,
  onceOver,
  onlyEnded,
  policiesDo,
  policiesStay,
  silencing,
  switches,
} from "../shows/maintenance.ts";
import { withId } from "../shows/named.ts";
import { rightsSaid } from "../shows/rights.ts";
import { onDate } from "../shows/when.ts";
import {
  DATES,
  maintenance,
  newEscalation,
  now,
  theMaintenance,
  until,
} from "./on-call.ts";
import type { DeskMarks } from "./refusing.ts";

const EVERY_TEAM = "FOR EVERY TEAM";
const DECIDES = "Decides for every team whom an alarm reaches.";

const policy = { policy: sitePolicyName };
const POLICY = { policy: "policyId" };
const POLICY_DOES =
  "It can change every team's alarms and whom they CALL, or SILENCE them, ahead of their own policies";
/** Atlassian applies the site's policies from the top; one with `continue` lets the next apply too. */
const FIRST_FITS =
  "The first that fits an alarm applies, and later ones only if it lets them";
const NO_MORE =
  "What it changed or silenced then meets the next policy that fits, or none";
const thePolicy = (call: Pick<LineOf<"policy">, "most" | "name" | "text">) =>
  `the policy ${withId(call, "policy", "policyId")}`;
const policyNow = now("/alerts/policies/{policy}", POLICY, [
  "enabled",
  "order",
]);

const rules = { whom: theirNames("body.rules.entity") };
const thisOne = { maintenance: maintenanceName, now: switchedNow };
const CHANGES = {
  ...maintenance,
  "body.endDate": onDate("until"),
  "body.startDate": onDate("from"),
};

export const everyTeam: DeskMarks = {
  "api::delete-organization": {
    asks: asks({
      names: { organization: organizationName("organizationId") },
      said: ["organizationId"],
      says: (call) =>
        `Delete for good, at EVERY desk, the organisation ${withId(call, "organization", "organizationId")}. Everyone in it loses the desks and requests they reach only through it; their accounts stay`,
    }),
    mark: "sends",
    why: "Takes from everyone in it what it shares, for good.",
  },
  "api::revoke-portal-only-access-for-user": {
    asks: asks({
      people: ["accountId"],
      said: ["accountId"],
      says: (call) =>
        `Take the customer portal of EVERY desk from ${call.holder(call.text("accountId"))}. They can no longer sign in there, raise a request or see their own, until an admin gives it back`,
    }),
    mark: "sends",
    why: "Takes somebody's way into every desk's portal.",
  },
  "ops::assign-custom-role": {
    asks: asks({
      names: { rights: roleRights, role: roleName },
      people: ["body.accountId"],
      said: ["body.accountId", "body.roleId"],
      says: (call) =>
        `WHOLE SITE: give ${call.holder(call.text("body.accountId"))} the role ${withId(call, "role", "body.roleId")}, which may replace theirs: ${rightsSaid(call.names("rights"))}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.accountId", "has to name whom")(given) ??
      (listAt(given, "names", "rights").length === 0
        ? "names.rights has to say what the role allows"
        : undefined),
    why: "Gives somebody rights over every team's alarms.",
  },
  "ops::cancel-global-maintenance": {
    asks: asks({
      names: thisOne,
      said: ["id"],
      says: (call) =>
        `${EVERY_TEAM}: end now, for good, ${theMaintenance(call)}, which switches ${switches(call)}: ${onceOver(call)}`,
    }),
    mark: "sends",
    refusedFor: nowUnclear,
    why: DECIDES,
  },
  "ops::create-global-escalation": {
    asks: asks({
      also: newEscalation,
      names: { whom: theirNames("body.rules.recipient") },
      said: ["body.name"],
      says: ({ text }) =>
        `${EVERY_TEAM} to use: add the escalation ${whole(text("body.name"))}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.rules", "has to hold a step"),
    why: DECIDES,
  },
  "ops::create-global-maintenance": {
    asks: asks({
      also: maintenance,
      names: rules,
      said: DATES,
      says: (call) =>
        `${silencing(call)}${EVERY_TEAM}: add a maintenance, ${until(call)}${policiesDo(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.rules", "has to say what is switched")(given) ??
      lacks("body.startDate", "has to say when it begins")(given) ??
      lacks("body.endDate", "has to say when it ends")(given),
    why: DECIDES,
  },
  "ops::delete-global-maintenance": {
    asks: asks({
      names: thisOne,
      said: ["id"],
      says: (call) =>
        `${EVERY_TEAM}: delete for good ${theMaintenance(call)}, which switches ${switches(call)}: none of that happens then${policiesStay(call)}${onlyEnded(call)}`,
    }),
    mark: "sends",
    refusedFor: nowUnclear,
    why: DECIDES,
  },
  "ops::delete-global-policies": {
    asks: asks({
      names: policy,
      said: ["policyId"],
      says: (call) =>
        `${EVERY_TEAM}: delete for good ${thePolicy(call)}. ${NO_MORE}`,
    }),
    mark: "sends",
    why: DECIDES,
  },
  "ops::disable-global-policy": {
    asks: asks({
      names: policy,
      said: ["policyId"],
      says: (call) =>
        `${EVERY_TEAM}: SWITCH OFF ${thePolicy(call)}. ${NO_MORE}`,
    }),
    before: policyNow,
    mark: "sends",
    why: DECIDES,
  },
  "ops::enable-global-policy": {
    asks: asks({
      names: policy,
      said: ["policyId"],
      says: (call) =>
        `${EVERY_TEAM}: switch on ${thePolicy(call)}. ${POLICY_DOES}`,
    }),
    before: policyNow,
    mark: "sends",
    why: DECIDES,
  },
  "ops::policies-create-global-policy": {
    asks: asks({
      names: {
        ...policy,
        place: placeNow("/alerts/policies/{policy}", POLICY),
      },
      said: ["body.order", "policyId"],
      says: (call) =>
        `${EVERY_TEAM}: move ${thePolicy(call)} from place ${call.name("place")} to ${call.text("body.order")}. ${FIRST_FITS}. Any can SILENCE it`,
    }),
    before: policyNow,
    mark: "sends",
    refusedFor: (given) =>
      notNumbers("place")(given) ??
      lacks("body.order", "has to be the new place")(given),
    why: DECIDES,
  },
  "ops::update-global-maintenance": {
    asks: asks({
      also: CHANGES,
      names: { ...thisOne, ...rules },
      said: ["id"],
      says: (call) =>
        `${silencing(call)}${EVERY_TEAM}: change ${theMaintenance(call)}, ${becomes(call)}`,
    }),
    before: now("/maintenances/{maintenance}", { maintenance: "id" }, [
      "description",
      "endDate",
      "rules",
      "startDate",
    ]),
    mark: "sends",
    refusedFor: (given) =>
      nowUnclear(given) ?? dropsAll(given) ?? changesNothing(CHANGES)(given),
    why: DECIDES,
  },
};
