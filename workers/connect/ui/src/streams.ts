// What somebody typed may be an email, a phone number or a login, or half of one, which no pattern
// tells. So it goes when the console goes on a stream or a shared screen, whatever it is.
import { useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";

/**
 * How often the console went on a stream while this was drawn. As a `key` it draws a field anew, in
 * the very change that covers the page, and what was typed in it is gone.
 */
export const useStreams = (): number => {
  const live = useBroadcasting();
  const [seen, setSeen] = useState({ live, times: 0 });
  if (seen.live !== live) {
    setSeen({ live, times: live ? seen.times + 1 : seen.times });
  }
  return seen.times;
};
