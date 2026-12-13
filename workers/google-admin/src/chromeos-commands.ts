// Commands sent to a ChromeOS device, such as reboot or remote powerwash, and their outcome.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/customer.devices.chromeos
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import { BASE, DeviceId } from "./chromeos.ts";
import {
  account,
  ask,
  Failure,
  optional,
  reads,
  Segment,
  writes,
} from "./shared.ts";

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
  ...writes,
  description:
    "Sends a ChromeOS device a command: reboot, screenshot, set volume, wipe users, powerwash, remote desktop, logs. Read its outcome with chromeos::commands::get.",
  error: Failure,
  id: "google-admin::chromeos::issue-command",
  input: Schema.Struct({
    account,
    command: Schema.Literals([
      "REBOOT",
      "TAKE_A_SCREENSHOT",
      "SET_VOLUME",
      "WIPE_USERS",
      "REMOTE_POWERWASH",
      "DEVICE_START_CRD_SESSION",
      "CAPTURE_LOGS",
      "FETCH_CRD_AVAILABILITY_INFO",
      "FETCH_SUPPORT_PACKET",
    ]),
    device: DeviceId,
    payload: Schema.optionalKey(
      Schema.String.annotate({
        description:
          'JSON text some commands take, such as {"volume":50} for SET_VOLUME.',
      })
    ),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.command !== "SET_VOLUME" ||
        given.payload !== undefined ||
        'SET_VOLUME needs a payload such as {"volume":50}.'
    )
  ),
  output: Schema.Struct({ command_id: Schema.String }),
});

export const getCommand = defineFunction({
  ...reads,
  description:
    "Reads a command sent to a ChromeOS device: its state and result.",
  error: Failure,
  id: "google-admin::chromeos::commands::get",
  input: Schema.Struct({ account, command_id: Segment, device: DeviceId }),
  output: Command,
});

export const chromeosCommands = serve(
  implement(issueCommand, (input) =>
    ask(
      {
        account: input.account,
        body: {
          commandType: input.command,
          ...(input.payload === undefined ? {} : { payload: input.payload }),
        },
        method: "POST",
        params: { device: input.device },
        path: `${BASE}/{device}:issueCommand`,
      },
      Schema.Struct({ commandId: Schema.String })
    ).pipe(Effect.map((answer) => ({ command_id: answer.commandId })))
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
  )
);
