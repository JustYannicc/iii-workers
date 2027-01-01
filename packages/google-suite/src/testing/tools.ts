// For the tests of Google workers that call Google's own tools (`google-suite/testing/tools`): the tool
// schemas Google publishes, as `pnpm tool-schemas` wrote them, and Google's refusals as it documents
// them. Never imported by a worker's src/.
import type { PublishedTools, ToolReply } from "connect/testing";
import { toolReply } from "connect/testing";

import gmail from "./gmail-tools.json" with { type: "json" };

export { googleToolTable, unsortedFunctions } from "./tools-sorted.ts";

export const gmailTools: PublishedTools = gmail;

/** A failed call with Google's own error beside its sentence. */
export const googleRefusal = (
  code: number,
  status: string,
  reason?: string
): ToolReply => {
  const message = "Google's words, which nobody passes on.";
  return toolReply.fails(message, {
    "google.com/error": {
      code,
      details:
        reason === undefined
          ? []
          : [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                domain: "mcp.googleapis.com",
                reason,
              },
            ],
      message,
      status,
    },
  });
};

/** What Google answers when a person says no, and when their administrator does. */
export const googleDeclined = googleRefusal(
  400,
  "FAILED_PRECONDITION",
  "UserDeniedAction"
);
export const googleBlocked = googleRefusal(
  400,
  "FAILED_PRECONDITION",
  "AdminPolicyBlock"
);
