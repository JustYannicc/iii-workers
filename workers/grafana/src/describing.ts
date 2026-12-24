// The lines approval-gate shows beside a held call: one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import * as contracts from "./contracts.ts";

export const describeApiGetThroughLive = implementDescription(
  contracts.describeApiGetThrough,
  contracts.describeApiGetThrough.line
);
export const describeApiSendLive = implementDescription(
  contracts.describeApiSend,
  contracts.describeApiSend.line
);
export const describeAskAssistantLive = implementDescription(
  contracts.describeAskAssistant,
  contracts.describeAskAssistant.line
);
export const describeCreateAnnotationLive = implementDescription(
  contracts.describeCreateAnnotation,
  contracts.describeCreateAnnotation.line
);
export const describeCreateInviteLive = implementDescription(
  contracts.describeCreateInvite,
  contracts.describeCreateInvite.line
);
export const describeCreateSilenceLive = implementDescription(
  contracts.describeCreateSilence,
  contracts.describeCreateSilence.line
);
export const describeCreateTokenLive = implementDescription(
  contracts.describeCreateToken,
  contracts.describeCreateToken.line
);
export const describeExpireSilenceLive = implementDescription(
  contracts.describeExpireSilence,
  contracts.describeExpireSilence.line
);
export const describeInstallPluginLive = implementDescription(
  contracts.describeInstallPlugin,
  contracts.describeInstallPlugin.line
);
export const describeRevokeInviteLive = implementDescription(
  contracts.describeRevokeInvite,
  contracts.describeRevokeInvite.line
);
export const describeRunQueryLive = implementDescription(
  contracts.describeRunQuery,
  contracts.describeRunQuery.line
);
