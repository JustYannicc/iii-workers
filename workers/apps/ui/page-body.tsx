// The page itself, built into dist/page-body.js. page.tsx has the console load it when somebody opens
// the page. ConsolePage gives the page's atoms the tab's engine client.
import type { PageBodyProps } from "iii-effect-ui/page-from-module";
import { ConsolePage } from "iii-effect-ui/react";

import { Page } from "./src/page.tsx";

const PageBody = ({ host, ...props }: PageBodyProps) => {
  const { chat } = host;
  // Absent on older consoles: the page then shows no way to a run's chat.
  const openChat =
    chat?.openConversation === undefined
      ? undefined
      : (sessionId: string) => {
          chat.openConversation?.(sessionId);
        };
  return (
    <ConsolePage host={host}>
      <Page {...props} openChat={openChat} />
    </ConsolePage>
  );
};

export default PageBody;
