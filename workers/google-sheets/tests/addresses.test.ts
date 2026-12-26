// Who may edit protected cells, whom a spreadsheet is shared with and mailed to: each address says in the
// line what is odd about it.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

/** Which addresses of these calls the line does not say to be odd when a letter of them is. */
const unmarked = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: { readonly line: (input: I) => string },
  calls: readonly NoInfer<I>[],
  hosts: readonly string[] = []
) =>
  await unmarkedAddresses<I, O, E>({
    calls,
    contract,
    hosts,
    lineOf: async (input) => await Promise.resolve(describe.line(input)),
  });

const BO = "bo@example.com";
const CY = "cy@example.com";
const sheet = { spreadsheet_id: "s1" };

test("who may edit protected cells is said with what is odd about their address", async () => {
  const nobody = {
    description: null,
    domain_can_edit: false,
    groups: [],
    users: [],
    warning_only: false,
  };
  assert.deepEqual(
    await unmarked(
      contracts.changeProtection,
      contracts.describeChangeProtection,
      [
        {
          ...sheet,
          after: { ...nobody, groups: ["team@example.com"], users: [BO] },
          now: { ...nobody, users: [CY] },
          protected_range_id: 5,
          range: { sheet_id: 0 },
          spreadsheet_title: "Budget",
          tab_title: "Costs",
        },
      ]
    ),
    []
  );
});

test("so is whom it is shared with or mailed to, and anyone is no address", async () => {
  const sharing = { ...sheet, role: "writer" } as const;
  assert.deepEqual(
    [
      ...(await unmarked(
        contracts.shareSpreadsheet,
        contracts.describeShareSpreadsheet,
        [
          { ...sharing, with: { person: BO } },
          { ...sharing, with: { group: BO } },
          { ...sharing, with: { domain: "example.com" } },
        ],
        ["with.domain"]
      )),
      ...(await unmarked(
        contracts.emailSpreadsheet,
        contracts.describeEmailSpreadsheet,
        [
          {
            ...sheet,
            format: "pdf",
            mode: "attachment",
            subject: "Plan",
            to: [BO, CY],
          },
        ]
      )),
    ],
    []
  );
  assert.match(
    contracts.describeShareSpreadsheet.line({
      ...sharing,
      with: { anyone_with_link: true },
    }),
    /^Make ANYONE who has the link writer of /u
  );
});
