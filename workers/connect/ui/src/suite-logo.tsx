// A suite's logo in settings-04's square, its name written beside it: a declared row wears the
// logo its declaration names, when the page has it; any other row its own id's.
import { ServiceLogo } from "service-logos/react";

import type { SuiteRow } from "./suites.ts";

export const SuiteLogo = ({ suite }: { suite: SuiteRow }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
    <ServiceLogo
      decorative
      service={suite.declared?.logo ?? suite.id}
      size={24}
    />
  </span>
);
