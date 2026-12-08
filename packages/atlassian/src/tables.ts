// The operation tables scripts/openapi.ts wrote, one per Atlassian document.
import confluenceV1 from "../openapi/confluence-v1.json" with { type: "json" };
import confluenceV2 from "../openapi/confluence-v2.json" with { type: "json" };
import jiraServiceManagement from "../openapi/jira-service-management.json" with { type: "json" };
import jiraSoftware from "../openapi/jira-software.json" with { type: "json" };
import jira from "../openapi/jira.json" with { type: "json" };
import type { OperationTable } from "./api.ts";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- written by scripts/openapi.ts to this shape; tested in tests/api.test.ts
const table = (json: unknown) => json as OperationTable;

export const tables = {
  confluenceV1: table(confluenceV1),
  confluenceV2: table(confluenceV2),
  jira: table(jira),
  jiraServiceManagement: table(jiraServiceManagement),
  jiraSoftware: table(jiraSoftware),
};
