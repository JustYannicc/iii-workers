// A suite's logo in settings-04's square, its name written beside it: a declared row wears the
// logo its declaration names, when the page has it; any other row its own id's.
import { ConnectionLogo } from "./connection-logo.tsx";
import type { SuiteRow } from "./suites.ts";

export const SuiteLogo = ({ suite }: { suite: SuiteRow }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
    <ConnectionLogo
      decorative
      service={suite.id}
      declared={suite.declared?.logo}
      member={suite.connect.input.service}
      size={24}
    />
  </span>
);
