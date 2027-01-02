// Commands sent to a ChromeOS device, such as reboot or remote powerwash, and their outcome.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customer.devices.chromeos
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import { administers, asks, never, showsWhole } from "./asks.ts";
import { BASE, DeviceId, SerialNumber, theDevice } from "./chromeos.ts";
import { issueCommandLine } from "./lines/devices.ts";
import { refusedLine } from "./lines/said.ts";
import { account, ask, Failure, optional, reads, Segment } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";

const Command = Schema.Struct({
  commandExpireTime: optional,
  commandId: Schema.String,
  commandResult: Schema.optionalKey(
    Schema.Struct({
      commandResultPayload: optional,
      errorMessage: optional,
      executeTime: optional,
      result: optional,
    })
  ),
  issueTime: optional,
  payload: optional,
  state: optional,
  type: optional,
});

export const issueCommand = defineFunction({
  title: "Send a command to a Chromebook",
  ...asks(
    "google-admin::chromeos::issue-command",
    "Restarts a ChromeOS device, sets its volume, or asks whether remote desktop could be started on it. Read its outcome with google-admin::chromeos::commands::get. Wiping it, seeing its screen and taking it over are not among them: google-admin::chromeos::take-over says why."
  ),
  input: Schema.Struct({
    account,
    command: Schema.Literals([
      "REBOOT",
      "SET_VOLUME",
      "FETCH_CRD_AVAILABILITY_INFO",
    ]),
    delay_seconds: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 300, minimum: 0 })).annotate(
        {
          description:
            "For REBOOT: how long somebody using it is given; at once unless given.",
        }
      )
    ),
    device: DeviceId,
    serial_number_now: SerialNumber,
    volume: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })).annotate(
        { description: "For SET_VOLUME: from 0 to 100." }
      )
    ),
  }).check(
    showsWhole(issueCommandLine),
    Schema.makeFilter(({ command, delay_seconds, volume }) => {
      if ((command === "SET_VOLUME") !== (volume !== undefined)) {
        return "volume goes with SET_VOLUME, and only with it";
      }
      return delay_seconds === undefined || command === "REBOOT"
        ? true
        : "delay_seconds goes only with REBOOT";
    })
  ),
  output: Schema.Struct({ command_id: Schema.String }),
});
export const describeIssueCommand = describeContract(issueCommand);

export const takeOver = defineFunction({
  title: "Wipe or take control of a Chromebook",
  ...administers("google-admin::chromeos::take-over", {
    capability:
      "wiping a device, seeing or controlling somebody's screen, or taking logs of what they did",
    does: "Wipes a ChromeOS device or the people on it, starts a remote desktop on it, or takes a screenshot, logs or a support packet from it.",
    instead: "Devices > Chrome > Devices > the device",
  }),
  input: Schema.Struct({
    account,
    command: Schema.Literals([
      "WIPE_USERS",
      "REMOTE_POWERWASH",
      "DEVICE_START_CRD_SESSION",
      "TAKE_A_SCREENSHOT",
      "CAPTURE_LOGS",
      "FETCH_SUPPORT_PACKET",
    ]),
    device: DeviceId,
  }),
  output: Schema.Struct({ command_id: Schema.String }),
});
export const describeTakeOver = describeContract(takeOver);

export const getCommand = defineFunction({
  title: "Check a command sent to a Chromebook",
  ...reads,
  description:
    "Reads a command sent to a ChromeOS device: its state and result.",
  error: Failure,
  id: "google-admin::chromeos::commands::get",
  input: Schema.Struct({ account, command_id: Segment, device: DeviceId }),
  output: Command,
});

/** What a command takes, as the JSON text Google wants it in. */
const payloadOf = ({
  delay_seconds,
  volume,
}: {
  readonly delay_seconds?: number | undefined;
  readonly volume?: number | undefined;
}) => {
  if (volume !== undefined) {
    return JSON.stringify({ volume });
  }
  return delay_seconds === undefined
    ? undefined
    : JSON.stringify({ user_session_delay_seconds: delay_seconds });
};

export const chromeosCommands = serve(
  implement(issueCommand, (input) =>
    Effect.gen(function* send() {
      yield* requirePersonApproval(issueCommand);
      yield* takesAll(issueCommand, input);
      yield* theDevice(input.account, {
        id: input.device,
        serial_number_now: input.serial_number_now,
      });
      const answer = yield* ask(
        {
          account: input.account,
          body: given({
            commandType: input.command,
            payload: payloadOf(input),
          }),
          method: "POST",
          params: { device: input.device },
          path: `${BASE}/{device}:issueCommand`,
        },
        Schema.Struct({ commandId: Schema.String })
      );
      return { command_id: answer.commandId };
    })
  ),
  implement(
    takeOver,
    refusing(takeOver, () => never(takeOver))
  ),
  implement(getCommand, (input) =>
    ask(
      {
        account: input.account,
        params: { device: input.device, command_id: input.command_id },
        path: `${BASE}/{device}/commands/{command_id}`,
      },
      Command
    )
  ),
  describing(describeIssueCommand, issueCommandLine),
  describing(
    describeTakeOver,
    refusedLine("Wipe a ChromeOS device, see its screen or take it over")
  )
);
