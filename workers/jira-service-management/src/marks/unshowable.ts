// Writes others feel whose effect no line can put into words, so nobody can agree to them: data
// only apps read, settings that hold a key, conditions within conditions. They always refuse.
import { refusing } from "./refusing.ts";
import type { DeskMarks } from "./refusing.ts";

const IN_JIRA = "The person, in Jira.";

export const unshowable: DeskMarks = {
  ...refusing(
    {
      mark: "sends",
      refuses: "apps act on this hidden data, and no line can say what follows",
      route: "The app that keeps the data.",
      why: "Apps others rely on read it.",
    },
    [
      "api::delete-property",
      "api::servicedesk-delete-property",
      "api::servicedesk-set-property",
      "api::set-property",
    ]
  ),
  ...refusing(
    {
      mark: "sends",
      refuses:
        "the files stand in it by temporary ids, which tell the person nothing",
      route:
        "jira-service-management::attachments::add, which takes the files themselves and says who reads them, then ::comments::create for the text; or the text as the comment of the first.",
      why: "A customer can open the files, and is mailed.",
    },
    ["api::create-comment-with-attachment"]
  ),
  ...refusing(
    {
      mark: "sends",
      refuses:
        "a policy is conditions within conditions and twenty fields, more than a line holds",
      route: IN_JIRA,
      why: "It can change, delay or silence a team's alarms.",
    },
    ["ops::put-team-policies", "ops::team-policies-put-team-policies"]
  ),
  ...refusing(
    {
      mark: "sends",
      refuses:
        "its settings are a free form that can hold a key, which is not taken in clear, and no line can show the rest",
      route: IN_JIRA,
      why: "Alarms and tickets go to and from another system through it.",
    },
    [
      "ops::create-1",
      "ops::create-sync",
      "ops::integration-actions-update-1",
      "ops::integrations-create",
      "ops::sync-action-groups-create-1",
      "ops::sync-action-groups-update-1",
      "ops::sync-actions-create",
      "ops::sync-actions-update",
    ]
  ),
};
