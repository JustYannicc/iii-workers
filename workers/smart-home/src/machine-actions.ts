// Actions that reach the machine behind the home, or what it keeps, and not a device. Restoring a
// backup has a function of its own; for the rest, the question says what comes of a yes.
import { Effect } from "effect";

import { Refused } from "./contracts/errors.ts";

/** Restoring never runs as an ordinary action: one yes to its bare name says nothing of the loss. */
export const refuseRestore = (action: string) =>
  action.startsWith("hassio.restore_")
    ? Effect.fail(
        new Refused({
          reason:
            "restoring a backup replaces the home's setup and loses every change since; it never runs as an action (see smart-home::backups::restore). A person does it in the backend's own interface; in Home Assistant, Settings → System → Backups",
        })
      )
    : Effect.void;

const STOPS_ADD_ON =
  "This add-on stops until it is started again, and so does all that runs through it. If iii reaches the home through it, iii is locked out.";
const RESTARTS_ADD_ON =
  "This add-on restarts. All that runs through it stops until it is back, iii's own way in too if it is that.";
const WRITES_TO_ADD_ON =
  "This add-on is sent the input below, and may run it as a command.";

const OUTCOMES = new Map([
  [
    "hassio.host_shutdown",
    "The machine Home Assistant runs on powers off until someone turns it on by hand. Until then: no automations, no control from afar.",
  ],
  [
    "hassio.host_reboot",
    "The machine Home Assistant runs on reboots. Until it is back: no automations, no control from afar. If it does not come back, someone has to go to it.",
  ],
  [
    "homeassistant.stop",
    "Home Assistant stops, and may stay off until someone starts it by hand. Until then: no automations, no control from afar.",
  ],
  [
    "homeassistant.restart",
    "Home Assistant restarts. Until it is back: no automations, no control from afar. With safe_mode, custom integrations stay off until the next restart.",
  ],
  ["hassio.addon_stop", STOPS_ADD_ON],
  ["hassio.app_stop", STOPS_ADD_ON],
  ["hassio.addon_restart", RESTARTS_ADD_ON],
  ["hassio.app_restart", RESTARTS_ADD_ON],
  ["hassio.addon_stdin", WRITES_TO_ADD_ON],
  ["hassio.app_stdin", WRITES_TO_ADD_ON],
  [
    "update.install",
    "The update is installed now. What it updates may restart or not work meanwhile, and there may be no way back.",
  ],
  [
    "cloud.remote_disconnect",
    "Home Assistant's own link from outside is cut until it is connected again. If iii reaches the home through it, iii is locked out.",
  ],
  [
    "recorder.disable",
    "Nothing is recorded until recording is enabled again: that time stays missing from the history.",
  ],
  [
    "recorder.purge",
    "Recorded history older than keep_days is deleted for good, all of it at 0. Without keep_days, the recorder's own setting counts.",
  ],
  [
    "recorder.purge_entities",
    "The recorded history of what is named is deleted for good.",
  ],
]);

/** What comes of an action on the machine, in front of the action itself; nothing for a device's. */
export const withOutcome = (action: string, words: string) => {
  const outcome = OUTCOMES.get(action);
  return outcome === undefined ? words : `${outcome} ${words}`;
};
