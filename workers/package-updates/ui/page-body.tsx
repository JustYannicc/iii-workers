import type { PageBodyProps } from "iii-effect-ui/page-from-module";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

const PageBody = ({ host, ...props }: PageBodyProps) => (
  <ConsolePage host={host}>
    <Page {...props} />
  </ConsolePage>
);

export default PageBody;
