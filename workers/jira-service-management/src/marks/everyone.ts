// What decides what anybody may do, opens a way onto a server, hands out a key, or changes more
// than a line can name: no approval of one call says what follows, so no agent ever calls these,
// and they always refuse. They are denied in iii-permissions.yaml and in agent-guard's default list.
// What reaches everybody and still fits a line is in every-team.ts and assets-setup.ts, and asks.
import { refusing } from "./refusing.ts";
import type { DeskMarks } from "./refusing.ts";

const ADMIN = "A Jira admin, in Jira.";
const SECRET_STORE =
  "connect keeping a credential an answer hands out in iii's secret store and answering its secret:// reference.";

export const everyone: DeskMarks = {
  ...refusing(
    {
      mark: "administers",
      refuses: "it decides who may do what, now and later",
      route: ADMIN,
      why: "Gives or takes rights over alarms and on-call.",
    },
    [
      "ops::create",
      "ops::create-custom-role",
      "ops::custom-user-roles-delete",
      "ops::custom-user-roles-update",
      "ops::delete",
      "ops::update",
    ]
  ),
  ...refusing(
    {
      mark: "administers",
      refuses: "it holds for every team's alarms, and can silence them all",
      route: ADMIN,
      why: "Decides for every team whom an alarm reaches.",
    },
    ["ops::create-global-policy", "ops::put-global-policies"]
  ),
  "ops::create-jec-channel": {
    mark: "administers",
    refuses:
      "it opens a way onto a server and answers its key, a credential, which connect withholds, so the new channel's key would be lost",
    route: SECRET_STORE,
    why: "Opens a way for alarms to run programs on a server.",
  },
  ...refusing(
    {
      mark: "administers",
      refuses:
        "it reaches a server of the site's own, and no line says what happens there",
      route: ADMIN,
      why: "Runs, or cuts off, what a program on the site's own server does.",
    },
    ["ops::delete-jec-channel", "ops::send-jec-action"]
  ),
  "assets::generate-bearer-token": {
    mark: "administers",
    refuses:
      "it answers a bearer token for an Assets import source, a credential that would reach the function and the agent",
    route: SECRET_STORE,
    why: "Whoever has the token can change any number of objects.",
  },
  ...refusing(
    {
      mark: "administers",
      refuses:
        "everything in the schema is built on it, and no line says what follows for the objects",
      route: "An Assets admin, in Jira.",
      why: "Decides what everybody's Assets objects are and hold.",
    },
    [
      "assets::general-configuration-update",
      "assets::object-type-attribute-create",
      "assets::object-type-attribute-delete",
      "assets::object-type-attribute-update",
      "assets::object-type-delete",
      "assets::schema-delete",
      "assets::status-delete",
    ]
  ),
  ...refusing(
    {
      mark: "administers",
      refuses:
        "an import can change or delete any number of objects, and no line says which",
      route: "An Assets admin, in Jira.",
      why: "An import changes and deletes objects by itself.",
    },
    [
      "assets::create-failed-import-history",
      "assets::create-import-schedule",
      "assets::import-start",
      "assets::start-data-ingestion",
      "assets::submit-data-for-ingestion",
      "assets::submit-progress",
      "assets::submit-schema-and-mapping-configuration",
      "assets::update-import-schedule",
      "assets::update-schema-and-mapping-configuration",
    ]
  ),
};
