// A suite's logo: a declared row wears the logo its declaration names, when the page has it; any other
// row its own id's.
import { RowLogo } from "./connection-logo.tsx";
import type { SuiteRow } from "./suites.ts";

export const SuiteLogo = ({ suite }: { suite: SuiteRow }) => (
  <RowLogo
    declared={suite.declared?.logo}
    member={suite.connect.input.service}
    service={suite.id}
  />
);
