// The page itself, built into dist/page-body.js. page.tsx has the console load it when somebody opens
// the page. ConsolePage gives the page's atoms the tab's engine client.
import type { PageBodyProps } from "iii-effect-ui/page-from-module";
import { ConsolePage } from "iii-effect-ui/react";
import { configChangeId } from "iii-effect/client";

import { Page } from "./src/page.tsx";

/** Another greeting word: what the page showed before is not what greet says now. */
const POINTS_ELSEWHERE = [configChangeId("greeter")];

const PageBody = ({ host, ...props }: PageBodyProps) => (
  <ConsolePage forgetOn={POINTS_ELSEWHERE} host={host}>
    <Page {...props} />
  </ConsolePage>
);

export default PageBody;
