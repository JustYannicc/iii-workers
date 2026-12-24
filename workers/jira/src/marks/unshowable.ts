// Writes others see or feel whose effect no line can put into words, so nobody can agree to them:
// data only apps read, pictures, patches by position, things Atlassian names by a bare id. They
// always refuse, as do those only a provider's app may call.
import { refusing } from "./refusing.ts";
import type { JiraMarks } from "./refusing.ts";

export const unshowable: JiraMarks = {
  // Hidden data (properties) on issues, comments, projects, boards, sprints, dashboards and users
  ...refusing(
    {
      mark: "sends",
      refuses: "apps act on this hidden data, and no line can say what follows",
      route: "The app that keeps the data.",
      why: "Apps, searches and webhooks others rely on read it.",
    },
    [
      "agile::delete-board-property",
      "agile::delete-property",
      "agile::set-board-property",
      "agile::set-property",
      "api::bulk-delete-issue-property",
      "api::bulk-set-issue-properties-by-issue",
      "api::bulk-set-issue-property",
      "api::bulk-set-issues-properties-list",
      "api::delete-comment-property",
      "api::delete-dashboard-item-property",
      "api::delete-issue-property",
      "api::delete-project-property",
      "api::delete-user-property",
      "api::delete-worklog-property",
      "api::set-comment-property",
      "api::set-dashboard-item-property",
      "api::set-issue-property",
      "api::set-project-property",
      "api::set-user-property",
      "api::set-worklog-property",
    ]
  ),
  // Pictures
  ...refusing(
    {
      mark: "sends",
      refuses: "everyone sees the picture, and a line cannot show it",
      route: "The person, in Jira.",
      why: "Everyone sees it.",
    },
    [
      "api::create-issue-type-avatar",
      "api::create-project-avatar",
      "api::delete-avatar",
      "api::delete-project-avatar",
      "api::store-avatar",
      "api::update-project-avatar",
    ]
  ),
  // Plans changed by patches, which name what they change by its position
  ...refusing(
    {
      mark: "sends",
      refuses:
        "a patch says what it changes by its position, which tells the person nothing",
      route: "The person, in Jira.",
      why: "Changes a plan several people use.",
    },
    [
      "api::update-atlassian-team",
      "api::update-plan",
      "api::update-plan-only-team",
    ]
  ),
  // What Atlassian answers no name for
  ...refusing(
    {
      mark: "sends",
      refuses: "Jira does not say what the team is called, only its id",
      route: "The person, in Jira.",
      why: "Changes a plan several people use.",
    },
    ["api::add-atlassian-team", "api::remove-atlassian-team"]
  ),
  ...refusing(
    {
      mark: "sends",
      refuses:
        "Jira does not say what the agent is called, only its id, and it then acts by itself",
      route: "The person, in Jira.",
      why: "It works on issues by itself, and can cost Rovo credits.",
    },
    ["api::start-batch", "api::start-uniform"]
  ),
  // Builds, deployments, development, flags, security, incidents
  ...refusing(
    {
      mark: "sends",
      refuses:
        "Atlassian lets only a provider's app send it, not a person's sign-in",
      route: "A provider app's credential through connect.",
      why: "Shows or takes away data on issues others read, and starts automation.",
    },
    [
      "agile::delete-build-by-key",
      "agile::delete-builds-by-property",
      "agile::delete-by-properties",
      "agile::delete-component-by-id",
      "agile::delete-components-by-property",
      "agile::delete-deployment-by-key",
      "agile::delete-deployments-by-property",
      "agile::delete-entity",
      "agile::delete-entity-by-property",
      "agile::delete-feature-flag-by-id",
      "agile::delete-feature-flags-by-property",
      "agile::delete-incident-by-id",
      "agile::delete-linked-workspaces",
      "agile::delete-remote-link-by-id",
      "agile::delete-remote-links-by-property",
      "agile::delete-repository",
      "agile::delete-review-by-id",
      "agile::delete-vulnerabilities-by-property",
      "agile::delete-vulnerability-by-id",
      "agile::delete-workspaces",
      "agile::store-development-information",
      "agile::submit-builds",
      "agile::submit-components",
      "agile::submit-deployments",
      "agile::submit-entity",
      "agile::submit-feature-flags",
      "agile::submit-operations-workspaces",
      "agile::submit-remote-links",
      "agile::submit-vulnerabilities",
      "agile::submit-workspaces",
    ]
  ),
};
