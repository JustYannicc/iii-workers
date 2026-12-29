// What the page last said out loud, for its live region, in the reading for the mode the console is in:
// the sentence stays in the page, so an email in it goes once the console is on a stream.
import type { LiveAnnouncement } from "@iii-dev/console-ui";
import { useAtomValue, useBroadcasting } from "iii-effect-ui/react";
import { useMemo } from "react";

import { readAs } from "./both-ways.ts";
import { announcement } from "./state.ts";

export const useAnnouncement = (): LiveAnnouncement | null => {
  const said = useAtomValue(announcement);
  const live = useBroadcasting();
  return useMemo(
    () => said && { ...said, text: readAs(said.text, live) },
    [live, said]
  );
};
