// What only the rights asked for lately let an account do, and no line says yet: deleting what a
// team's alarms go through, and status pages, whose readers get mails, texts and calls of a
// webhook. They always refuse until their lines are written.
import { refusing } from "./refusing.ts";
import type { DeskMarks } from "./refusing.ts";

const NOT_YET =
  "this worker does not say yet what it would do in the person's name";
const LINE =
  "A line the person can approve: whom it reaches, and what is gone afterwards. Until then a person does it in Jira.";

export const later: DeskMarks = {
  ...refusing(
    {
      mark: "sends",
      refuses: NOT_YET,
      route: LINE,
      why: "Takes from a team what its alarms go through, or what it knows of one.",
    },
    [
      "ops::delete-1",
      "ops::delete-alert",
      "ops::delete-alert-note",
      "ops::delete-attachment",
      "ops::delete-escalation",
      "ops::delete-extra-property-from-alert",
      "ops::delete-forwarding",
      "ops::delete-heartbeat",
      "ops::delete-notification-rule",
      "ops::delete-notification-rule-step",
      "ops::delete-override",
      "ops::delete-rotation",
      "ops::delete-routing-rule",
      "ops::delete-schedule",
      "ops::delete-sync",
      "ops::delete-tags",
      "ops::delete-team-maintenance",
      "ops::integration-actions-delete",
      "ops::integrations-delete-1",
      "ops::remove-services",
      "ops::sync-action-groups-delete-1",
      "ops::sync-actions-delete",
      "ops::team-policies-delete-global-policies",
    ]
  ),
  ...refusing(
    {
      mark: "sends",
      refuses: NOT_YET,
      route: LINE,
      why: "A status page can be public, and its readers are mailed.",
    },
    [
      "ops::add-stakeholder-comms-group-members",
      "ops::batch-process-stakeholder-comms-components",
      "ops::bulk-create-stakeholder-comms-stakeholders",
      "ops::bulk-delete-stakeholder-comms-groups",
      "ops::bulk-delete-stakeholder-comms-stakeholders",
      "ops::create-stakeholder-comms-draft-page",
      "ops::create-stakeholder-comms-group",
      "ops::create-stakeholder-comms-incident",
      "ops::create-stakeholder-comms-page",
      "ops::create-stakeholder-comms-stakeholder",
      "ops::create-stakeholder-comms-subscriber",
      "ops::delete-stakeholder-comms-draft-page",
      "ops::delete-stakeholder-comms-group",
      "ops::delete-stakeholder-comms-page",
      "ops::delete-stakeholder-comms-page-permanently-alias",
      "ops::delete-stakeholder-comms-stakeholder",
      "ops::delete-stakeholder-comms-subscribers",
      "ops::permanent-delete-stakeholder-comms-page",
      "ops::publish-stakeholder-comms-draft-page",
      "ops::recover-deleted-stakeholder-comms-page",
      "ops::recover-stakeholder-comms-page",
      "ops::remove-stakeholder-comms-group-members",
      "ops::remove-stakeholder-comms-stakeholder-assignment",
      "ops::resend-stakeholder-comms-stakeholder-invite",
      "ops::soft-delete-stakeholder-comms-page",
      "ops::unpublish-stakeholder-comms-page",
      "ops::unsubscribe-stakeholder-comms-subscriber",
      "ops::update-stakeholder-comms-draft-page",
      "ops::update-stakeholder-comms-group",
      "ops::update-stakeholder-comms-incident",
      "ops::update-stakeholder-comms-page",
      "ops::update-stakeholder-comms-stakeholder",
    ]
  ),
};
