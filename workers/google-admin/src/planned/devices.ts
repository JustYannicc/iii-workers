// Not built yet, about devices: Chrome policies, managed Chrome browsers, endpoint devices.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";

import { administers } from "../asks.ts";
import { account, Done, Json, optional, OrgUnitId, reads } from "../shared.ts";
import { NextPage, paging, refusing } from "./refusal.ts";

export const updateChromePolicies = defineFunction({
  title: "Set Chrome policies (not offered)",
  ...administers("google-admin::chrome-policies::update", {
    capability:
      "changing Chrome policies for everybody and every device in an org unit",
    does: "Sets Chrome policies for the users, browsers or devices of one org unit.",
    instead: "Devices > Chrome > Settings",
  }),
  input: Schema.Struct({
    account,
    org_unit_id: OrgUnitId,
    policies: Schema.Array(
      Schema.Struct({
        additional_target_keys: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String).annotate({
            description:
              "What else the policy is for, such as app_id for chrome.users.apps.* or printer_id.",
          })
        ),
        schema: Schema.String.annotate({
          description:
            "The policy's schema, such as chrome.users.MaxConnectionsPerProxy.",
        }),
        value: Schema.Record(Schema.String, Json).annotate({
          description: "The policy's fields, as its schema names them.",
        }),
      })
    ).check(Schema.isMinLength(1)),
  }),
  output: Done,
});
export const describeUpdateChromePolicies =
  describeContract(updateChromePolicies);

export const ChromeBrowser = Schema.Struct({
  annotatedAssetId: optional,
  annotatedUser: optional,
  browserVersions: Schema.optionalKey(Schema.Array(Schema.String)),
  deviceId: Schema.String,
  lastActivityTime: optional,
  machineName: optional,
  orgUnitPath: optional,
  osPlatform: optional,
  osVersion: optional,
});

export const listChromeBrowsers = defineFunction({
  title: "List managed browsers (not offered)",
  ...reads,
  ...refusing(
    "Lists the Chrome browsers the Workspace manages, optionally under one org unit or matching a search."
  ),
  id: "google-admin::chrome-browsers::list",
  input: Schema.Struct({
    account,
    ...paging(100),
    org_unit: optional,
    query: optional,
  }),
  output: Schema.Struct({
    browsers: Schema.Array(ChromeBrowser),
    next_page_token: NextPage,
  }),
});

export const EndpointDevice = Schema.Struct({
  deviceType: optional,
  lastSyncTime: optional,
  model: optional,
  name: Schema.String,
  osVersion: optional,
  ownerType: optional,
  serialNumber: optional,
});

export const listEndpointDevices = defineFunction({
  title: "List computers (not offered)",
  ...reads,
  ...refusing(
    "Lists company-owned devices and Windows, Mac and Linux endpoints, optionally matching a filter (Android and iOS: google-admin::mobile-devices::list)."
  ),
  id: "google-admin::endpoint-devices::list",
  input: Schema.Struct({ account, ...paging(100), filter: optional }),
  output: Schema.Struct({
    devices: Schema.Array(EndpointDevice),
    next_page_token: NextPage,
  }),
});
