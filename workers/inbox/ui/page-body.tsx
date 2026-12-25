// The page itself, built into dist/page-body.js. page.tsx has the console load it when somebody opens
// the page. ConsolePage gives the page's atoms the tab's engine client.
import type { PageBodyProps } from "iii-effect-ui/page-from-module";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

const PageBody = ({ host, ...props }: PageBodyProps) => (
  <ConsolePage host={host}>
    <Page host={host} {...props} />
  </ConsolePage>
);

export default PageBody;
