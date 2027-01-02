// Not built yet, about security: alerts, Vault, security and app settings, SSO, third-party app
// access and context-aware access levels.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";

import { administers } from "../asks.ts";
import {
  account,
  Done,
  Json,
  Key,
  optional,
  OrgUnitId,
  reads,
} from "../shared.ts";
import { NextPage, paging, refusing } from "./refusal.ts";

export const Alert = Schema.Struct({
  alertId: Schema.String,
  createTime: optional,
  metadata: Schema.optionalKey(
    Schema.Struct({ severity: optional, status: optional })
  ),
  source: optional,
  startTime: optional,
  type: optional,
});

export const listAlerts = defineFunction({
  title: "List alerts (not offered)",
  ...reads,
  ...refusing(
    "Lists the security alert center's alerts, optionally matching a filter."
  ),
  id: "google-admin::alerts::list",
  input: Schema.Struct({
    account,
    ...paging(1000),
    filter: Schema.optionalKey(
      Schema.String.annotate({
        description: 'Such as type="Suspicious login".',
      })
    ),
    order_by: optional,
  }),
  output: Schema.Struct({
    alerts: Schema.Array(Alert),
    next_page_token: NextPage,
  }),
});

export const Matter = Schema.Struct({
  description: optional,
  matterId: Schema.String,
  name: Schema.String,
  state: optional,
});

export const listVaultMatters = defineFunction({
  title: "List Vault matters (not offered)",
  ...reads,
  ...refusing("Lists Vault matters, the cases holds and exports belong to."),
  id: "google-admin::vault::matters::list",
  input: Schema.Struct({
    account,
    ...paging(100),
    state: Schema.optionalKey(Schema.Literals(["OPEN", "CLOSED", "DELETED"])),
  }),
  output: Schema.Struct({
    matters: Schema.Array(Matter),
    next_page_token: NextPage,
  }),
});

export const Setting = Schema.Struct({
  group: optional,
  org_unit: optional,
  type: Schema.String,
  value: Schema.Record(Schema.String, Json),
});

const Applies = {
  group: Schema.optionalKey(
    Key.annotate({
      description: "Only for this group; the org unit's otherwise.",
    })
  ),
  org_unit_id: Schema.optionalKey(OrgUnitId),
};

export const listSettings = defineFunction({
  title: "List settings (not offered)",
  ...reads,
  ...refusing(
    "Lists security and app settings and where each applies: two-step enforcement, password policy, Drive and Calendar sharing and more."
  ),
  id: "google-admin::settings::list",
  input: Schema.Struct({
    account,
    ...paging(100),
    type: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only settings of this type, such as security.two_step_verification_enforcement.",
      })
    ),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    settings: Schema.Array(Setting),
  }),
});

export const updateSettings = defineFunction({
  title: "Change a setting (not offered)",
  ...administers("google-admin::settings::update", {
    capability:
      "changing a security, app or Gmail setting for everybody it applies to",
    does: "Changes one security, app or Gmail setting for the Workspace, one org unit or one group.",
    instead: "Security, or Apps > Google Workspace",
  }),
  input: Schema.Struct({
    account,
    ...Applies,
    type: Schema.String.annotate({
      description: "The setting, such as drive_and_docs.external_sharing.",
    }),
    value: Schema.Record(Schema.String, Json).annotate({
      description: "The setting's fields, as Google names them.",
    }),
  }),
  output: Done,
});
export const describeUpdateSettings = describeContract(updateSettings);

export const SsoProfile = Schema.Struct({
  assignments: Schema.Array(
    Schema.Struct({
      ssoMode: optional,
      targetGroup: optional,
      targetOrgUnit: optional,
    })
  ).annotate({ description: "Which org units or groups sign in through it." }),
  displayName: optional,
  entityId: optional,
  name: Schema.String,
  signInUri: optional,
});

export const listSsoProfiles = defineFunction({
  title: "List sign-on profiles (not offered)",
  ...reads,
  ...refusing(
    "Lists single sign-on profiles and the identity provider each uses."
  ),
  id: "google-admin::sso-profiles::list",
  input: Schema.Struct({ account, ...paging(100) }),
  output: Schema.Struct({
    next_page_token: NextPage,
    profiles: Schema.Array(SsoProfile),
  }),
});

export const updateAppAccess = defineFunction({
  title: "Set what an app may reach (not offered)",
  ...administers("google-admin::app-access::update", {
    capability: "what an app may reach of everybody's data",
    does: "Sets whether a third-party app may reach the Workspace's data through OAuth: trusted, limited or blocked.",
    instead: "Security > API controls > App access control",
  }),
  input: Schema.Struct({
    access: Schema.Literals(["trusted", "limited", "blocked"]),
    account,
    app: Schema.String.annotate({ description: "The app's OAuth client id." }),
    org_unit_id: Schema.optionalKey(OrgUnitId),
  }),
  output: Done,
});
export const describeUpdateAppAccess = describeContract(updateAppAccess);

export const AccessLevel = Schema.Struct({
  description: optional,
  name: Schema.String,
  title: optional,
});

export const listAccessLevels = defineFunction({
  title: "List access levels (not offered)",
  ...reads,
  ...refusing("Lists the context-aware access levels of an access policy."),
  id: "google-admin::access-levels::list",
  input: Schema.Struct({
    account,
    ...paging(100),
    policy: Schema.String.annotate({
      description:
        "The access policy's id, as Access Context Manager gives it.",
    }),
  }),
  output: Schema.Struct({
    access_levels: Schema.Array(AccessLevel),
    next_page_token: NextPage,
  }),
});

export const SamlApp = Schema.Struct({
  entityId: optional,
  name: Schema.String,
  status: optional,
});

export const listSamlApps = defineFunction({
  title: "List SAML apps (not offered)",
  ...reads,
  ...refusing(
    "Lists the SAML apps the Workspace signs people in to, and whether each is on."
  ),
  id: "google-admin::saml-apps::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ apps: Schema.Array(SamlApp) }),
});
