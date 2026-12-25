// The writes that always refuse. Data only apps read, whose effect no line can put into words;
// what the sign-in has no right to; and what no approval of one call
// bounds, which nobody but a person at Confluence itself should do.
import { refusing } from "./refusing.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const HIDDEN = {
  mark: "sends",
  refuses: "apps act on this hidden data, and no line can say what follows",
  route: "The app that keeps the data.",
  why: "Every app can read and change every property, and apps decide by them what others see.",
} as const;
/** The three writes of one thing's properties. */
const propertiesOf = (thing: string) => [
  `api::create-${thing}-property`,
  `api::delete-${thing}-property-by-id`,
  `api::update-${thing}-property-by-id`,
];
const NO_RIGHT = "the sign-in is not given the right to it";
const AN_ADMIN = "An admin, in Confluence's settings.";

export const unshowable: ConfluenceMarks = {
  ...refusing(
    HIDDEN,
    [
      "attachment",
      "comment",
      "custom-content",
      "database",
      "folder",
      "smart-link",
      "space",
      "whiteboard",
    ].flatMap(propertiesOf)
  ),
  ...refusing(HIDDEN, [
    "api-v1::create-user-property",
    "api-v1::delete-user-property",
    "api-v1::update-user-property",
  ]),
  ...refusing(
    {
      ...HIDDEN,
      refuses: "it is the content of an app, which only the app can say",
      route: "The app it belongs to.",
      why: "An app's own content, seen by whoever uses the app.",
    },
    [
      "api::create-custom-content",
      "api::delete-custom-content",
      "api::update-custom-content",
    ]
  ),
  "api-v1::add-custom-content-permissions": {
    mark: "sends",
    refuses: "Atlassian lets only an app change its own content's rights",
    route: "The app it belongs to.",
    why: "Gives people rights to an app's content in a space.",
  },
  ...refusing(
    {
      mark: "sends",
      refuses: NO_RIGHT,
      route:
        "The person, in Confluence: Share or restrict on the slides themselves.",
      why: "Somebody sees or edits it who could not, or no longer does who could.",
    },
    [
      "api::add-slide-permissions",
      "api::delete-slide-permissions",
      "api::set-slide-permissions",
      "api::set-slide-restriction-state",
    ]
  ),
  "api-v1::update-look-and-feel": {
    mark: "sends",
    refuses: NO_RIGHT,
    route: "A space admin, in the space's settings under Look and feel.",
    why: "Everyone in the space sees its look.",
  },
  ...refusing(
    {
      mark: "administers",
      refuses: NO_RIGHT,
      route: AN_ADMIN,
      why: "Decides who may do what in many spaces, or on the whole site.",
    },
    [
      "api::bulk-assign-space-permission-roles",
      "api::bulk-remove-space-permission-access",
      "api::create-space-role",
      "api::delete-space-role",
      "api::generate-space-permission-combinations",
      "api::update-space-role",
      "api-v1::add-user-to-group-by-group-id",
      "api-v1::create-group",
      "api-v1::remove-group-by-id",
      "api-v1::remove-member-from-group-by-group-id",
    ]
  ),
  ...refusing(
    {
      mark: "administers",
      refuses: NO_RIGHT,
      route: AN_ADMIN,
      why: "Changes the record of who did what on the site.",
    },
    ["api-v1::create-audit-record", "api-v1::set-retention-period"]
  ),
  ...refusing(
    {
      mark: "administers",
      refuses: NO_RIGHT,
      route: AN_ADMIN,
      why: "Changes how the whole site looks to everyone.",
    },
    [
      "api-v1::reset-look-and-feel-settings",
      "api-v1::update-look-and-feel-settings",
    ]
  ),
};
