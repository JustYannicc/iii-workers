/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What runs without a person: each everyday action with the data it may carry. An action is
// everyday only for the keys named here and the values each allows; any other key, any value
// outside, needs a person, so a field a backend adds later opens nothing. A person widens it in
// the `sensitive.everyday` setting.
import { Schema } from "effect";

const valueType = <T extends string>(kind: T) =>
  Schema.Literal(kind).annotate({
    title: "Value type",
    description:
      "This type determines which values the action accepts without asking.",
  });

/** What one data key may hold. */
export const Allowed = Schema.Union([
  Schema.Struct({
    kind: valueType("range"),
    max: Schema.Finite.annotate({
      title: "Maximum value",
      description: "Ask before allowing a number above this limit.",
    }),
    min: Schema.Finite.annotate({
      title: "Minimum value",
      description: "Ask before allowing a number below this limit.",
    }),
  }).annotate({ description: "A number from min to max." }),
  Schema.Struct({
    kind: valueType("oneOf"),
    values: Schema.Array(Schema.Union([Schema.String, Schema.Finite])).annotate(
      {
        title: "Allowed values",
        description: "Ask before allowing any value outside this list.",
      }
    ),
  }).annotate({ description: "Exactly one of these values." }),
  Schema.Struct({
    kind: valueType("flag"),
  }).annotate({
    description: "true or false.",
  }),
  Schema.Struct({
    kind: valueType("text"),
  }).annotate({
    description:
      "Plain text of up to 255 characters: no template, no entity id.",
  }),
  Schema.Struct({
    kind: valueType("texts"),
  }).annotate({
    description: "A list of plain texts, such as area ids.",
  }),
  Schema.Struct({
    kind: valueType("numbers"),
    max: Schema.Finite.annotate({
      title: "Maximum value",
      description: "Ask before allowing a number above this limit.",
    }),
    min: Schema.Finite.annotate({
      title: "Minimum value",
      description: "Ask before allowing a number below this limit.",
    }),
    most: Schema.Int.annotate({
      title: "Maximum list length",
      description: "Ask before allowing more numbers than this.",
    }),
  }).annotate({
    description:
      "A list of at most `most` numbers, each from min to max (a colour).",
  }),
  Schema.Struct({
    kind: valueType("setpoint"),
    of: Schema.Literals(["heating", "hotWater"]).annotate({
      title: "Temperature range",
      description: "Apply the limits for heating or hot water.",
    }),
  }).annotate({
    description:
      "A temperature within the `setpoint` setting's range for heating or hot water, read in the unit each entity reports.",
  }),
  Schema.Struct({
    kind: valueType("media"),
    patterns: Schema.Array(Schema.String).annotate({
      title: "Allowed media",
      description:
        "Allow matching media IDs without asking when the other checks pass.",
    }),
  }).annotate({
    description:
      "A media id matching one of these patterns (`*` for any run of characters): a library item or a station, never an address or synthesised speech.",
  }),
  Schema.Struct({
    kind: valueType("targets"),
  }).annotate({
    description: "A list of entity ids the call's target names too.",
  }),
]);
export type Allowed = typeof Allowed.Type;

/** Which of the entities a call reaches an entry holds for; every one of the action's kind must. */
export const Only = Schema.Struct({
  deviceClasses: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      title: "Allowed device types",
      description:
        "Ask before acting on a device with an unlisted or missing device type.",
    })
  ),
  trusted: Schema.optionalKey(
    Schema.Boolean.annotate({
      title: "Require a trusted device",
      description: "Apply this rule only to devices on the trusted list.",
    })
  ),
});
export type Only = typeof Only.Type;

export const Everyday = Schema.Struct({
  action: Schema.String.annotate({
    title: "Action pattern",
    description: "Match an action by name, using * for any text.",
  }),
  data: Schema.Record(Schema.String, Allowed).annotate({
    title: "Allowed inputs",
    description: "Choose which inputs this action may use without asking.",
  }),
  only: Schema.optionalKey(
    Only.annotate({
      title: "Device restrictions",
      description:
        "Apply this rule only to devices that meet these conditions.",
    })
  ),
});
export type Everyday = typeof Everyday.Type;

const range = (min: number, max: number): Allowed => ({
  kind: "range",
  max,
  min,
});
const oneOf = (...values: readonly (string | number)[]): Allowed => ({
  kind: "oneOf",
  values,
});
const FLAG: Allowed = { kind: "flag" };
const TEXT: Allowed = { kind: "text" };
const TEXTS: Allowed = { kind: "texts" };
const TARGETS: Allowed = { kind: "targets" };
const COLOUR: Allowed = { kind: "numbers", max: 360, min: 0, most: 4 };
const HEATING: Allowed = { kind: "setpoint", of: "heating" };
const HOT_WATER: Allowed = { kind: "setpoint", of: "hotWater" };
const TRANSITION = range(0, 300);

/** A library item or a station: never an http(s) address, a template or synthesised speech. */
const PLAYABLE: Allowed = {
  kind: "media",
  patterns: [
    "library://*",
    "spotify:*",
    "apple_music:*",
    "tidal:*",
    "deezer:*",
    "qobuz:*",
    "ytmusic:*",
    "tunein:*",
    "radiobrowser:*",
    "media-source://radio_browser/*",
    "media-source://media_source/local/*",
  ],
};
const MEDIA_TYPES = oneOf(
  "music",
  "track",
  "album",
  "artist",
  "playlist",
  "radio",
  "channel",
  "podcast",
  "episode",
  "audiobook"
);

const entry = (
  action: string,
  data: Readonly<Record<string, Allowed>> = {},
  only?: Only
): Everyday => (only === undefined ? { action, data } : { action, data, only });

// A cover opens without a person only when its device class says it is one of these: a cover
// with no class, or a garage door, a gate or a door, needs one.
// A cover of class window is a motorised window, not a covering: opening it needs a person.
const WINDOW_COVERING: Only = {
  deviceClasses: ["blind", "shade", "curtain", "awning", "shutter"],
};

// A switch or a remote can be anything (a gate's relay, a space heater, a water main): it runs
// without a person only where the person trusted it.
const TRUSTED: Only = { trusted: true };

const LIGHT = {
  brightness: range(0, 255),
  brightness_pct: range(0, 100),
  brightness_step: range(-255, 255),
  brightness_step_pct: range(-100, 100),
  color_temp_kelvin: range(1000, 12_000),
  effect: TEXT,
  flash: oneOf("short", "long"),
  hs_color: COLOUR,
  rgb_color: COLOUR,
  transition: TRANSITION,
  xy_color: COLOUR,
};

/** The defaults: lights, switches, fans, covers, heating within range, media, vacuums. */
export const EVERYDAY: readonly Everyday[] = [
  entry("light.turn_on", LIGHT),
  entry("light.toggle", LIGHT),
  entry("light.turn_off", {
    flash: oneOf("short", "long"),
    transition: TRANSITION,
  }),
  entry("switch.turn_on", {}, TRUSTED),
  entry("switch.turn_off", {}, TRUSTED),
  entry("switch.toggle", {}, TRUSTED),
  entry("fan.turn_on", { percentage: range(0, 100), preset_mode: TEXT }),
  entry("fan.turn_off"),
  entry("fan.toggle"),
  entry("fan.set_percentage", { percentage: range(0, 100) }),
  entry("fan.increase_speed", { percentage_step: range(0, 100) }),
  entry("fan.decrease_speed", { percentage_step: range(0, 100) }),
  entry("fan.oscillate", { oscillating: FLAG }),
  entry("fan.set_direction", { direction: oneOf("forward", "reverse") }),
  entry("fan.set_preset_mode", { preset_mode: TEXT }),
  entry("cover.open_cover", {}, WINDOW_COVERING),
  // Closing a gate or a garage door can close it on a person or a car: same condition as open.
  entry("cover.close_cover", {}, WINDOW_COVERING),
  entry("cover.stop_cover"),
  entry("cover.toggle", {}, WINDOW_COVERING),
  entry(
    "cover.set_cover_position",
    { position: range(0, 100) },
    WINDOW_COVERING
  ),
  entry("cover.open_cover_tilt", {}, WINDOW_COVERING),
  entry("cover.close_cover_tilt", {}, WINDOW_COVERING),
  entry("cover.stop_cover_tilt"),
  entry(
    "cover.set_cover_tilt_position",
    { tilt_position: range(0, 100) },
    WINDOW_COVERING
  ),
  entry("climate.turn_on"),
  entry("climate.set_temperature", {
    target_temp_high: HEATING,
    target_temp_low: HEATING,
    temperature: HEATING,
  }),
  entry("climate.set_hvac_mode", {
    // Only modes that heat: cool, dry and fan_only leave a heater cold.
    hvac_mode: oneOf("heat", "heat_cool", "auto"),
  }),
  entry("climate.set_preset_mode", { preset_mode: TEXT }),
  entry("climate.set_fan_mode", { fan_mode: TEXT }),
  entry("climate.set_swing_mode", { swing_mode: TEXT }),
  entry("climate.set_humidity", { humidity: range(30, 60) }),
  entry("humidifier.turn_on"),
  entry("humidifier.turn_off"),
  entry("humidifier.set_humidity", { humidity: range(30, 60) }),
  entry("humidifier.set_mode", { mode: TEXT }),
  entry("water_heater.turn_on"),
  entry("water_heater.set_temperature", { temperature: HOT_WATER }),
  entry("water_heater.set_operation_mode", {
    operation_mode: oneOf(
      "eco",
      "electric",
      "gas",
      "heat_pump",
      "high_demand",
      "performance"
    ),
  }),
  entry("media_player.turn_on"),
  entry("media_player.turn_off"),
  entry("media_player.toggle"),
  entry("media_player.media_play"),
  entry("media_player.media_pause"),
  entry("media_player.media_play_pause"),
  entry("media_player.media_stop"),
  entry("media_player.media_next_track"),
  entry("media_player.media_previous_track"),
  entry("media_player.volume_up"),
  entry("media_player.volume_down"),
  entry("media_player.volume_set", { volume_level: range(0, 1) }),
  entry("media_player.volume_mute", { is_volume_muted: FLAG }),
  entry("media_player.media_seek", { seek_position: range(0, 86_400) }),
  entry("media_player.shuffle_set", { shuffle: FLAG }),
  entry("media_player.repeat_set", { repeat: oneOf("off", "all", "one") }),
  entry("media_player.select_source", { source: TEXT }),
  entry("media_player.join", { group_members: TARGETS }),
  entry("media_player.unjoin"),
  entry("media_player.play_media", {
    enqueue: oneOf("play", "next", "add", "replace"),
    media_content_id: PLAYABLE,
    media_content_type: MEDIA_TYPES,
  }),
  entry("music_assistant.play_media", {
    enqueue: oneOf("play", "next", "add", "replace", "replace_next"),
    media_id: PLAYABLE,
    media_type: MEDIA_TYPES,
    radio_mode: FLAG,
  }),
  entry("vacuum.start"),
  entry("vacuum.pause"),
  entry("vacuum.stop"),
  entry("vacuum.start_pause"),
  entry("vacuum.return_to_base"),
  entry("vacuum.locate"),
  entry("vacuum.clean_spot"),
  entry("vacuum.set_fan_speed", { fan_speed: TEXT }),
  entry("vacuum.clean_area", { cleaning_area_id: TEXTS }),
  entry("scene.turn_on", { transition: TRANSITION }),
  entry("homeassistant.turn_on"),
  entry("homeassistant.turn_off"),
  entry("homeassistant.update_entity"),
  entry("remote.turn_on", { activity: TEXT }, TRUSTED),
  entry("remote.turn_off", {}, TRUSTED),
  entry("weather.get_forecasts", {
    type: oneOf("daily", "hourly", "twice_daily"),
  }),
  entry("calendar.get_events", {
    duration: TEXT,
    end_date_time: TEXT,
    start_date_time: TEXT,
  }),
];
