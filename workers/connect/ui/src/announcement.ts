// What the page last said out loud, for its live region. The sentence stays in the page, so an email in
// it goes once the console is on a stream: the region is emptied then, and stays so until the next
// one. In its other reading it would be spoken once more.
import type { LiveAnnouncement } from "@iii-dev/console-ui";
import { useAtomValue, useBroadcasting } from "iii-effect-ui/react";
import { useMemo, useState } from "react";

import { readAs } from "./both-ways.ts";
import { announcement } from "./state.ts";

export const useAnnouncement = (): LiveAnnouncement | null => {
  const said = useAtomValue(announcement);
  const live = useBroadcasting();
  const [heard, setHeard] = useState({ isOver: false, live, said });
  if (heard.said !== said) {
    setHeard({ isOver: false, live, said });
  } else if (heard.live !== live) {
    setHeard({ isOver: true, live, said });
  }
  const { isOver } = heard;
  return useMemo(
    () => (isOver ? null : said && { ...said, text: readAs(said.text, live) }),
    [isOver, live, said]
  );
};
