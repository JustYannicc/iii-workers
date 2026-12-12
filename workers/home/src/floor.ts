// What needs a person whatever the settings say. The sensitive setting's actions, entities and
// deviceClasses only add to these: any worker can call configuration::set, so a setting that
// could empty the list could unlock a door. An everyday entry or a trust that meets the floor
// lets nothing through.
import type { Settings } from "./settings.ts";

type Rules = Settings["sensitive"];

export const FLOOR_ACTIONS: readonly string[] = [
  "lock.*",
  "alarm_control_panel.*",
  // A mower's blades: always a person's call.
  "lawn_mower.*",
  // Switched off, a heater or a boiler can let pipes freeze or a home go cold.
  "climate.turn_off",
  "water_heater.turn_off",
  "valve.*",
  "scene.apply",
  "homeassistant.restart",
  "homeassistant.stop",
  "hassio.host_*",
  "hassio.backup_*",
  "hassio.restore_*",
  "hassio.addon_*",
  "hassio.app_*",
  "update.install",
  "shell_command.*",
  "python_script.*",
  "rest_command.*",
  "mqtt.publish",
  "zha.issue_zigbee_cluster_command",
  "zha.set_zigbee_cluster_attribute",
  "zha.issue_zigbee_group_command",
  "zha.permit",
  "zwave_js.set_value",
  "zwave_js.multicast_set_value",
  "zwave_js.set_config_parameter",
  "zwave_js.invoke_cc_api",
  "knx.send",
  "modbus.write_*",
  "deconz.configure",
  "homematic.set_*",
  "esphome.*",
  "cloud.remote_connect",
  "recorder.purge*",
  "recorder.disable",
  "conversation.process",
  // Messages and speech reach people; a siren wakes the street.
  "notify.*",
  "tts.*",
  "siren.*",
];

export const FLOOR_ENTITIES: readonly string[] = [
  "*oven*",
  "*steamer*",
  "*steam_oven*",
  "*_hob",
  "*_hob_*",
  "*.hob",
  "*.hob_*",
  "*cooktop*",
  "*stove*",
  "*garage_door*",
  "switch.*garage*",
  "switch.*gate*",
  "button.*garage*",
  "button.*gate*",
  "remote.*garage*",
  "remote.*gate*",
  "cover.*garage*",
  "cover.*gate*",
  "switch.*valve*",
  "switch.*shutoff*",
  "switch.*siren*",
  "switch.*alarm*",
  // What does harm when switched off: food spoils, pipes freeze.
  "*freezer*",
  "*fridge*",
  "*boiler*",
  "*gefrier*",
  "*tiefkühl*",
  "*kühl*",
  "*kuehl*",
  "*refrigerator*",
  "*pump*",
  "*aquarium*",
  "*router*",
  "*server*",
  "*garagentor*",
  // A script or an automation named for a gate, a garage or a lock: trust never runs it.
  "script.*garage*",
  "script.*gate*",
  "script.*unlock*",
  "automation.*garage*",
  "automation.*gate*",
  "automation.*unlock*",
];

export const FLOOR_DEVICE_CLASSES: readonly string[] = [
  "cover.garage",
  "cover.gate",
  "cover.door",
  "valve.water",
  "valve.gas",
  // A relay beside a sensor that says a door or a garage door: the relay opens it.
  "binary_sensor.door",
  "binary_sensor.garage_door",
];

const union = (floor: readonly string[], more: readonly string[]) => [
  ...new Set([...floor, ...more]),
];

/** The rules a judge reads: the setting's, never below the floor. */
export const withFloor = (rules: Rules): Rules => ({
  ...rules,
  actions: union(FLOOR_ACTIONS, rules.actions),
  deviceClasses: union(FLOOR_DEVICE_CLASSES, rules.deviceClasses),
  entities: union(FLOOR_ENTITIES, rules.entities),
});
