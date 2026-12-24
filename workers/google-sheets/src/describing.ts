// The lines approval-gate shows beside a held call, one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import {
  describeAddComment,
  describeAnyFormula,
  describeAskGemini,
  describeChangeProtection,
  describeCopyAnyTab,
  describeCopySpreadsheet,
  describeEmailSpreadsheet,
  describeInstallAddOn,
  describeLinkForm,
  describePublishSpreadsheet,
  describeRestoreVersion,
  describeShareSpreadsheet,
} from "./contracts.ts";

export const describeAddCommentLive = implementDescription(
  describeAddComment,
  describeAddComment.line
);
export const describeAnyFormulaLive = implementDescription(
  describeAnyFormula,
  describeAnyFormula.line
);
export const describeAskGeminiLive = implementDescription(
  describeAskGemini,
  describeAskGemini.line
);
export const describeChangeProtectionLive = implementDescription(
  describeChangeProtection,
  describeChangeProtection.line
);
export const describeCopyAnyTabLive = implementDescription(
  describeCopyAnyTab,
  describeCopyAnyTab.line
);
export const describeCopySpreadsheetLive = implementDescription(
  describeCopySpreadsheet,
  describeCopySpreadsheet.line
);
export const describeEmailSpreadsheetLive = implementDescription(
  describeEmailSpreadsheet,
  describeEmailSpreadsheet.line
);
export const describeInstallAddOnLive = implementDescription(
  describeInstallAddOn,
  describeInstallAddOn.line
);
export const describeLinkFormLive = implementDescription(
  describeLinkForm,
  describeLinkForm.line
);
export const describePublishSpreadsheetLive = implementDescription(
  describePublishSpreadsheet,
  describePublishSpreadsheet.line
);
export const describeRestoreVersionLive = implementDescription(
  describeRestoreVersion,
  describeRestoreVersion.line
);
export const describeShareSpreadsheetLive = implementDescription(
  describeShareSpreadsheet,
  describeShareSpreadsheet.line
);

export const describing = [
  describeAddCommentLive,
  describeAnyFormulaLive,
  describeAskGeminiLive,
  describeChangeProtectionLive,
  describeCopyAnyTabLive,
  describeCopySpreadsheetLive,
  describeEmailSpreadsheetLive,
  describeInstallAddOnLive,
  describeLinkFormLive,
  describePublishSpreadsheetLive,
  describeRestoreVersionLive,
  describeShareSpreadsheetLive,
] as const;
