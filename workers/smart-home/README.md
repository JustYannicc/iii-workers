# smart-home

One place for a home, whatever runs it. Agents, apps and other workers see the same functions for every backend:

- **Reading:** floors and rooms, every device and sensor with its live state, the actions on offer, history, pictures.
- **Acting:** any action on an entity, a device or a room.
- **Events:** one event on every change of state.
- **Shortcuts:** scenes and automations, media players and speakers, vacuums, and appliances that run programmes.

iii ships nothing for homes, so this layer is built the way iii builds its own. Like `judge` with its `judge-*` providers, it finds its backends by function id. A backend worker serves the `<backend>::home::…` functions of `providerContracts` (exported by `smart-home/provider`) and is part of the home from the moment it starts. The first backend is `home-assistant`. Devices that never touch Home Assistant join the same way, behind the same functions.

## Install

```sh
iii call compose::add worker=smart-home worker=home-assistant
```

It needs one or more backend workers (a worker serving the provider contract below, such as one for Home Assistant), iii's `rules` and `approval-gate` for what needs a person, iii's `state` for quotes and picture records, and iii's `storage` for pictures. Set on the machine:

- `HOME_BACKENDS`: the backend workers, comma-separated (`HOME_BACKENDS=home-assistant`). Any worker can register `<name>::home::info`, so the layer takes only the workers named here as backends; unset, it has none, and `smart-home::backends::list` shows each worker serving the contract that it does not name.
- `HOME_PICTURES_BUCKET`: an existing bucket in iii's storage; it defaults to `home`.

## Quickstart

Home asks before changing anything by default. Reading states, listing devices, looking at a picture, and checking a forecast or calendar need no exception. Refreshing an entity (`homeassistant.update_entity`) does not count as a change and runs without an exception, but the other checks on its action and target still apply. A change needs one approval for the whole action, even if the target is a scene, several devices or a room. Use the [two approval steps](#when-a-person-allows-it) when a call returns `Sensitive`. Setting the volume before playback or the fan speed before vacuuming takes two actions. Each needs its own approval unless exempt.

```sh
iii call smart-home::backends::list
# { "contract": 2, "backends": [ { "backend": "home-assistant", "connected": true, "usable": true, "entities": 129, … } ] }

iii call smart-home::states::list --json '{"area":"home-assistant:kitchen"}'
# { "states": [ { "entity": "home-assistant:light.ceiling", "kind": "light", "state": "off", … } ], "next_cursor": null, "problems": [] }

iii call smart-home::actions::call --json '{"action":"light.turn_on","target":{"areas":["home-assistant:kitchen"]},"data":{"brightness_pct":40}}'
# Sensitive by default. Request a quote for the whole room with smart-home::actions::ask.

iii call smart-home::actions::call --json '{"action":"lock.unlock","target":{"entities":["home-assistant:lock.front_door"]}}'
# Sensitive even with a lock exception. Request a quote with smart-home::actions::ask.
```

The vocabulary is Home Assistant's, which most home software already speaks: kinds (`light`, `cover`, `media_player`), actions as `kind.verb` (`light.turn_on`), and attribute names (`brightness`, `media_title`, `fan_speed_list`). A backend that is not Home Assistant maps to it.

A lookup returns `Unavailable` when a configured backend is offline. If discovery fails, `smart-home::backends::list` also returns `Unavailable`. Check `problems` even on lists of vacuums, appliances, players, scenes and automations.

Every id is `<backend>:<the backend's own id>`, so several backends can sit side by side. A list asks every backend and answers what each gave, plus a `problems` entry for each that could not answer. Every list but `smart-home::backends::list` comes a page at a time: pass `next_cursor` back as `cursor`, and `limit` for the page's size (100 unless given).

## Configuration

Entry `default-smart-home` in the default Compose namespace (`smart-home` when started directly). Change it with `configuration::set`; the next call uses it.

Any worker may call `configuration::set`, so the settings that say what needs a person can only add to a floor kept in code (`src/floor.ts`): locks, alarms, valves, sirens, mowers, messages and speech, raw transports, the host and its add-ons, heating or hot water off, and the entities and device classes of garages, gates, ovens, freezers and the like. An `everyday` entry or a `trusted` pattern that meets the floor lets nothing through: `trusted: ["*"]` still leaves a lock, a garage's relay or a script named for a gate to a person.

| Setting | Default | What it does |
| --- | --- | --- |
| `sensitive.everyday` | see [the defaults](#what-needs-a-person-by-default) | The actions eligible for exceptions, each with the data keys it may carry and what each may hold (a range, a set of values, plain text, a colour, a setpoint, a library item or station, the target's own players). **Every other action, key or value needs a person**, a script or an automation in `sensitive.trusted` aside: a message to a person, speech, an address to play, an integration's own commands, the backend's host and add-ons, helpers, and anything a backend adds later |
| `sensitive.trusted` | none | What the person trusts an agent with, by entity id or area id: scripts, automations, template entities and scenes a backend cannot see into, and switches and remotes, none of which run without a person otherwise. A trusted entity whose name, device or wiring the rules below match still needs a person |
| `sensitive.actions` | none beyond the floor | Actions sensitive even when `everyday` names them, added to [the floor](#what-needs-a-person-by-default) |
| `sensitive.entities` | none beyond the floor | **Always ask for these entities** overrides exceptions for all kinds, including heating and hot water. Match the entity ID, friendly name or device name, ignoring case and accents |
| `sensitive.withoutAsking` | `[]` | **These may change without asking** accepts an exact full entity ID such as `home-assistant:light.desk` or a whole kind such as `light` across all backends. No wildcards. The built-in checks still apply to what is listed: a gate's relay set up as a light and called "Hoftor" asks. One whose name calls it a light ("Hoftor Licht", "Gate light") counts as a lamp and does not |
| `sensitive.setpoint` | heating 5–30, hot water 40–60 | Even for exceptions, ask if the requested setpoint falls outside this range in °C after conversion from the device unit, or if the unit is unknown |
| `sensitive.deviceClasses` | none beyond the floor (garage, gate and door covers, water and gas valves, door sensors) | Kinds of entity, as `kind.device_class`, any action on which is sensitive, whatever their name, added to the floor |
| `sensitive.away` | starting a vacuum or a mower | Actions that need approval when nobody is home, when the backend cannot tell, or always while `person` is withheld. `*` stands for any text. Docking an exempt vacuum can run while away |
| `attributeChanges` | light, climate, cover, fan, media player, vacuum, water heater, humidifier | Kinds whose attribute-only changes `smart-home::on-change` raises |
| `ignore` | the sun, updates, signal-strength and last-seen sensors | Entities `smart-home::on-change` never raises |
| `appliances.*` | common keys for time left, end, programme, phase and status | How `smart-home::appliances::list` reads an appliance's sensors |
| `historyHours` | `24` | How far back `smart-home::history` reads when not told |
| `pictures` | `{ "maxBytes": 10485760, "minutes": 10 }` | The maximum accepted picture size in bytes, and link lifetime and sweep age in minutes (1–60) |
| `media.storedLinkMinutes` | `180` | How long the signed link `smart-home::media::play-from-storage` hands the players works, in minutes (5–1440). A player may fetch parts of the file for as long as it plays, so keep it longer than the longest file |
| `readLimit` | `20000` | Most states, devices, areas or actions read from one backend to answer a list; past it the backend is listed under `problems` |
| `timeoutSeconds` | `10` | How long the layer waits for a backend |
| `withheld` | `["person", "device_tracker"]` | Kinds of entity home never hands out, [who is home](#who-is-home-is-not-handed-out); `[]` hands everything out |

```json
{
  "id": "default-smart-home",
  "value": {
    "sensitive": {
      "withoutAsking": ["light", "home-assistant:climate.hall"],
      "entities": ["light.porch"]
    }
  }
}
```

### Who is home is not handed out

By default home answers nothing about a `person` or a `device_tracker`, to any caller: no state, attribute, history, picture or change event of one comes out of any function. A function that names one (`smart-home::states::get`, `smart-home::history`, `smart-home::image`, an action's target) answers `NotFound`, as for an entity that is not there; a list leaves it out, a device lists its other entities, a picture taken before the kind was withheld opens no more, and a `Sensitive` answer says "an entity home does not hand out" where it would name one. Another entity that names a person in its attributes (a group's members) keeps them; the person's own state and attributes still stay out. For both everyday actions and actions a person approved, home passes through the backend's `response` as opaque JSON without filtering it.

It is other people's whereabouts too, and "nobody is home" is the one fact whose leak lets someone plan a break-in. When `person` is withheld, actions on `sensitive.away` that would otherwise ask only while nobody is home always ask, so the answer cannot reveal whether anyone is home. Alarm, lock and door states stay readable. The setting lists kinds, matched against the part of an entity id before its dot, case aside; `withheld: []` hands everything out again, and `["person", "device_tracker", "zone"]` withholds more.

### What needs a person

The example above allows ordinary lighting changes except on the porch. The built-in name patterns for pumps and boilers do not apply to heaters and hot-water tanks. Your own always-ask patterns still apply. The hall thermostat can change within its limits. If any entity in a request lacks an exception or matches an always-ask rule, the entire change needs approval. An old list of trusted scripts, switches or remotes grants no exception by itself. The same check applies to scenes, automations, media and vacuum shortcuts.

A call is judged by everything it reaches, as its backend reports it:

- the entities the action applies to, with areas and devices expanded and the members of groups and scenes included;
- each entity's kind, device class and device name;
- whether it is the relay of something guarded: hidden behind another entity, or on a device that also holds a lock, a valve or an alarm;
- whether it runs actions of its author's choosing.

An area or a device its backend reports nothing in never runs without a person: it may hold a garage door all the same. Asked about, it is refused, since there is nothing to name. A script or an automation runs only through `turn_on`, `turn_off`, `toggle` and `trigger`; any other verb (`script.unlock_front_door`) runs the script it names, which needs trust under that name, whatever the target says. A template or an entity id the target does not name, anywhere in the data (a trusted script's `variables` included), needs a person.

An entity reached from an action of another kind counts as its own action of the same name. A scene that sets a lock is as sensitive as unlocking it.

The layer does not take a backend's word alone where that would let a call through:

- a script or an automation is opaque whatever its backend reports, and running one by name, or on a target its backend reported nothing of that kind for, needs a person;
- an entity the call names that its backend does not report back cannot be judged, so the call needs a person;
- an id is plain parts (letters, digits, `_`, joined by single `.` or `-`), checked before any backend is asked.

An action's `data` is judged too, on every path (`smart-home::actions::call`, `ask` and every shortcut), and it fails closed: an everyday action is everyday only for the data keys its entry in `sensitive.everyday` names and the values each allows. Any other key, any value outside, a template (`{{`, `{%`, `{#`) anywhere, or an entity id anywhere that the target does not name (in any case, padded, or in a list) needs a person, so a field a backend adds later opens nothing. Speaking (`tts.speak`), announcing, and playing an address or synthesised speech are not everyday: an exempt player can play a library item or a station without asking.

Anything sensitive fails with `Sensitive`, naming what matched. Every acting function also tells the rules guard that it writes.

#### What needs a person by default

Each of these is a setting, written here from the settings themselves:

<!-- defaults: written by node scripts/defaults.ts -->

- **These may change without asking** (`sensitive.withoutAsking`): none.
- **Everyday actions** (`sensitive.everyday`) and the data they accept. Changes still require an exception for every entity and must pass all other checks.
  - `light.turn_on`: brightness (0–255), brightness_pct (0–100), brightness_step (-255–255), brightness_step_pct (-100–100), color_temp_kelvin (1000–12000), effect (text), flash (short | long), hs_color (up to 4 numbers 0–360), rgb_color (up to 4 numbers 0–360), transition (0–300), xy_color (up to 4 numbers 0–360)
  - `light.toggle`: brightness (0–255), brightness_pct (0–100), brightness_step (-255–255), brightness_step_pct (-100–100), color_temp_kelvin (1000–12000), effect (text), flash (short | long), hs_color (up to 4 numbers 0–360), rgb_color (up to 4 numbers 0–360), transition (0–300), xy_color (up to 4 numbers 0–360)
  - `light.turn_off`: flash (short | long), transition (0–300)
  - `switch.turn_on`, no data
  - `switch.turn_off`, no data
  - `switch.toggle`, no data
  - `fan.turn_on`: percentage (0–100), preset_mode (text)
  - `fan.turn_off`, no data
  - `fan.toggle`, no data
  - `fan.set_percentage`: percentage (0–100)
  - `fan.increase_speed`: percentage_step (0–100)
  - `fan.decrease_speed`: percentage_step (0–100)
  - `fan.oscillate`: oscillating (flag)
  - `fan.set_direction`: direction (forward | reverse)
  - `fan.set_preset_mode`: preset_mode (text)
  - `cover.open_cover`, no data
  - `cover.close_cover`, no data
  - `cover.stop_cover`, no data
  - `cover.toggle`, no data
  - `cover.set_cover_position`: position (0–100)
  - `cover.open_cover_tilt`, no data
  - `cover.close_cover_tilt`, no data
  - `cover.stop_cover_tilt`, no data
  - `cover.set_cover_tilt_position`: tilt_position (0–100)
  - `climate.turn_on`, no data
  - `climate.set_temperature`: target_temp_high (a heating setpoint on an exempt device), target_temp_low (a heating setpoint on an exempt device), temperature (a heating setpoint on an exempt device)
  - `climate.set_hvac_mode`: hvac_mode (heat | heat_cool | auto)
  - `climate.set_preset_mode`: preset_mode (text)
  - `climate.set_fan_mode`: fan_mode (text)
  - `climate.set_swing_mode`: swing_mode (text)
  - `climate.set_humidity`: humidity (30–60)
  - `humidifier.turn_on`, no data
  - `humidifier.turn_off`, no data
  - `humidifier.set_humidity`: humidity (30–60)
  - `humidifier.set_mode`: mode (text)
  - `water_heater.turn_on`, no data
  - `water_heater.set_temperature`: temperature (a hot-water setpoint on an exempt device)
  - `water_heater.set_operation_mode`: operation_mode (eco | electric | gas | heat_pump | high_demand | performance)
  - `media_player.turn_on`, no data
  - `media_player.turn_off`, no data
  - `media_player.toggle`, no data
  - `media_player.media_play`, no data
  - `media_player.media_pause`, no data
  - `media_player.media_play_pause`, no data
  - `media_player.media_stop`, no data
  - `media_player.media_next_track`, no data
  - `media_player.media_previous_track`, no data
  - `media_player.volume_up`, no data
  - `media_player.volume_down`, no data
  - `media_player.volume_set`: volume_level (0–1)
  - `media_player.volume_mute`: is_volume_muted (flag)
  - `media_player.media_seek`: seek_position (0–86400)
  - `media_player.shuffle_set`: shuffle (flag)
  - `media_player.repeat_set`: repeat (off | all | one)
  - `media_player.select_source`: source (text)
  - `media_player.join`: group_members (targets)
  - `media_player.unjoin`, no data
  - `media_player.play_media`: enqueue (play | next | add | replace), media_content_id (library://* | spotify:* | apple_music:* | tidal:* | deezer:* | qobuz:* | ytmusic:* | tunein:* | radiobrowser:* | media-source://radio_browser/* | media-source://media_source/local/*), media_content_type (music | track | album | artist | playlist | radio | channel | podcast | episode | audiobook)
  - `music_assistant.play_media`: enqueue (play | next | add | replace | replace_next), media_id (library://* | spotify:* | apple_music:* | tidal:* | deezer:* | qobuz:* | ytmusic:* | tunein:* | radiobrowser:* | media-source://radio_browser/* | media-source://media_source/local/*), media_type (music | track | album | artist | playlist | radio | channel | podcast | episode | audiobook), radio_mode (flag)
  - `vacuum.start`, no data
  - `vacuum.pause`, no data
  - `vacuum.stop`, no data
  - `vacuum.start_pause`, no data
  - `vacuum.return_to_base`, no data
  - `vacuum.locate`, no data
  - `vacuum.clean_spot`, no data
  - `vacuum.set_fan_speed`: fan_speed (text)
  - `vacuum.clean_area`: cleaning_area_id (texts)
  - `scene.turn_on`: transition (0–300)
  - `homeassistant.turn_on`, no data
  - `homeassistant.turn_off`, no data
  - `homeassistant.update_entity`, no data
  - `remote.turn_on`: activity (text)
  - `remote.turn_off`, no data
  - `weather.get_forecasts`: type (daily | hourly | twice_daily)
  - `calendar.get_events`: duration (text), end_date_time (text), start_date_time (text)
- **Actions that always need a person** (the floor in `src/floor.ts`, plus `sensitive.actions`): `lock.*`, `alarm_control_panel.*`, `lawn_mower.*`, `climate.turn_off`, `water_heater.turn_off`, `valve.*`, `scene.apply`, `homeassistant.restart`, `homeassistant.stop`, `hassio.host_*`, `hassio.backup_*`, `hassio.restore_*`, `hassio.addon_*`, `hassio.app_*`, `update.install`, `shell_command.*`, `python_script.*`, `rest_command.*`, `mqtt.publish`, `zha.issue_zigbee_cluster_command`, `zha.set_zigbee_cluster_attribute`, `zha.issue_zigbee_group_command`, `zha.permit`, `zwave_js.set_value`, `zwave_js.multicast_set_value`, `zwave_js.set_config_parameter`, `zwave_js.invoke_cc_api`, `knx.send`, `modbus.write_*`, `deconz.configure`, `homematic.set_*`, `esphome.*`, `cloud.remote_connect`, `recorder.purge*`, `recorder.disable`, `conversation.process`, `notify.*`, `tts.*`, `siren.*`.
- **Entities any action on which needs a person** (the floor, plus `sensitive.entities`), by entity id, friendly name or device name, case and accents aside: `*oven*`, `*steamer*`, `*steam_oven*`, `*_hob`, `*_hob_*`, `*.hob`, `*.hob_*`, `*cooktop*`, `*stove*`, `*garage_door*`, `switch.*garage*`, `switch.*gate*`, `button.*garage*`, `button.*gate*`, `remote.*garage*`, `remote.*gate*`, `cover.*garage*`, `cover.*gate*`, `switch.*valve*`, `switch.*shutoff*`, `switch.*siren*`, `switch.*alarm*`, `*freezer*`, `*fridge*`, `*boiler*`, `*gefrier*`, `*tiefkühl*`, `*kühl*`, `*kuehl*`, `*refrigerator*`, `*pump*`, `*aquarium*`, `*router*`, `*server*`, `*garagentor*`, `script.*garage*`, `script.*gate*`, `script.*unlock*`, `automation.*garage*`, `automation.*gate*`, `automation.*unlock*`.
- **Device classes** (the floor, plus `sensitive.deviceClasses`): `cover.garage`, `cover.gate`, `cover.door`, `valve.water`, `valve.gas`, `binary_sensor.door`, `binary_sensor.garage_door`.
- **When nobody is home or people are withheld** (`sensitive.away`): `vacuum.start`, `vacuum.start_pause`, `vacuum.clean_*`, `vacuum.send_command`, `lawn_mower.start_mowing`.
- **Setpoint limits for exceptions** (`sensitive.setpoint`, °C, read in each entity's unit): heating 5–30, hot water 40–60.
- **Trusted scripts and automations** (`sensitive.trusted`): none.

<!-- /defaults -->

Switches, remotes and covers are judged by kind, never by name alone. A switch or a remote can be anything (a gate's relay, a space heater, a freezer, a water main), so none runs without a person unless `sensitive.trusted` names it or its area; a cover opens without one only when its device class says it is a blind, a shade, a curtain, an awning or a shutter (a motorised window is not a covering), and closing one takes the same condition, since a gate or a garage door can close on a person or a car; stopping an exempt cover stays everyday. A trusted switch named or wired like a gate, a garage or a door (a door or garage-door sensor on its device) still needs a person, and so does a light or a fan in front of a relay: one with a switch on its device ("Switch as X"), or one its backend says works a switch, unless trusted, and always one whose device is named for a garage or a gate, one whose own name or id says that it opens or heats something, holds back water or gas or is a siren (a relay set up as a light and called "Hoftor" or "Ofen Wohnzimmer"), and one whose device is called a door, a gate, a valve of the home's water or gas or a heater; a device called only "Sauna" or "Kamin" can have a lamp of its own and does not count. A light that calls itself a lamp is one ("Front door light", "Sauna Licht"), and so is one that dims; neither asks for such a name unless it is a heater's ("Infrarotheizung") or, where it only goes on and off, that of what works a door ("Türöffner Licht", "Gate relay light"). So a gate's relay set up as a light and called "Gate light" runs once lights are an exception: name it for what it is, or in `sensitive.entities`. A light called after a place is no heater ("Kaffeetisch", "Boiler room"). The entity ids listed above still ask, for lamps too: one in an oven does as `light.kitchen_oven_light`, and not for its device's name alone. A fan asks by its name whatever its speeds. An entity its backend reports as another kind than its id says (a lock reported as a light) needs a person. Stopping a script needs trust, as starting one does: it can stop a safety sequence half way. A scene that sets a heater or hot-water tank always needs approval, whichever action turns the scene on, because it can switch them off. A mower always needs a person.

**What it cannot see.** The rules judge what a call reaches, not what reacts to it. A helper a person trusted (`input_boolean`, `input_select`, `timer`, `counter`) or an everyday light that an automation listens to can open something when it changes, and a plain switch wired to a garage door's motor, with nothing in its name, device or device class to say so, looks like any switch. No backend reports triggers, so nothing here can catch either. Name such a helper or switch in `sensitive.entities`, or keep the automation from listening to something an agent may change.

### When a person allows it

The question names everything the call reaches, not only what it was asked for (`src/question.ts`): a room, a device, a scene or a group is followed by what is in it, each entity with its id, name and area. What the action passes by, such as a sensor in a room that is turned off, is left out.

- **Where that is more than the 256 characters of the approval card,** the first line counts lights, players, switches, fans, helpers and the like by kind ("9 lights, 2 players"), and the whole list follows below it. Such a call runs only on a yes to the call shown whole.
- **Always named in the first line:** locks, alarms, covers, valves, sirens, cameras, heaters, every kind not in that list, what does what its author wrote, what the floor or `sensitive` guards, such as an oven's plug, the relay of a lock or a garage door, a number that is a temperature, and a plug, a button, a helper, a fan, a humidifier or a lamp whose name says that it opens or heats something or sounds an alarm, in English or German (`src/called.ts`). A lamp that dims or changes colour is counted whatever door, garage or room it is called after, unless `sensitive.entities` names it or it is called a heater ("Infrarotheizung"). A radiator's own valve switches are counted beside it; a valve called after the home's water or gas is named on any device. Names are a hint: a plug called "Plug 3" that heats is counted, unless `sensitive.entities` names it. If those alone do not fit, `ask` refuses: ask for fewer.
- **A scene** says what it may do to those ("may lock or unlock Front door"), since a backend reports what a scene sets and not to what. **A script, an automation, a template, an integration's own scene and a light that works a switch behind it** "can do more than is listed here".
- **A target in the data** (`entity_id`, `area_id` and the like) is refused, as `smart-home::actions::call` refuses it: name it in `target`, where the question sees it. A script with a field of that name cannot be run with it from here. A `device_id` is taken where the call has no `target`, since some actions know their device by it alone (an appliance's programme): the question names what the action reaches on that device. What `scene.apply` sets is looked up like a target and named with the state it gets. A group in it is refused: name what it holds. `scene.apply` takes no target, and a `backend` that is not the target's is refused.
- **Kinds in `withheld`** are counted, never named: "and 2 you keep hidden, among them 1 lock". The kind is said of what the first line always names.
- **A heater's own switches and numbers** (a child lock, a mode) are counted where the heater is named beside them, and named with it where it is not. A number that is a temperature is always named: with its value before and after where the call sets it, and with its value now where a scene may.
- **A command or a raw message** (`shell_command.*`, `mqtt.publish`, `zha.*` and the like) says that it reaches "what your home does not say".
- **What was asked is what runs.** A room or a device is fixed to the entities in it when it was asked. If a scene or a group holds something else by the time of the yes, `call-sensitive` refuses with `QuoteRefused` (`changed`) and has to be asked again. A room in which nothing takes the action is refused at `ask`.

`smart-home::actions::call` and the shortcuts look at what they reach right before they act, and a call of two steps looks again before the second. What is left are the moments in between, and what no backend reports: an automation that reacts to an exempt device, and what a group light holds whose integration does not list it (a Zigbee group, say): an exception for one covers whatever is in it.

The other players of a speaker group count as reached, since they may follow the one named: a group that holds a player that is no exception asks, for playing, pausing, volume and any other action on it. A call of two steps (volume, then play; fan speed, then start) says in its failure when the first one ran.

For a temperature change of heaters alone, the question includes each device, its previous setpoint at quote time and the requested one, in its own unit. For a single temperature in the same unit on several devices, Home can show the shared ID prefix and new temperature once. Ranges and requests that also change a mode use the full description. If a temperature question exceeds 256 characters, ask for fewer targets. Heating ranges show both requested limits. Home says when a value or unit is unknown. It never substitutes the measured room temperature for a missing setpoint.

Restoring a backup (`hassio.restore_full`, `hassio.restore_partial`) is refused as an action, whoever asks; the refusal says where a person does it. For the other actions that reach the machine or what it keeps, the question first says what comes of a yes: shutting down or rebooting the host, stopping or restarting Home Assistant, stopping, restarting or writing to an add-on, installing an update, cutting Home Assistant's own link from outside, and deleting recorded history or no longer recording it (`src/machine-actions.ts`).

A question longer than 256 characters requires a gate that can confirm the person saw the whole request and a worker configured to verify its signed receipt. Otherwise ask for fewer targets.

What needs a person runs in two steps:

1. `smart-home::actions::ask` takes the same input as `smart-home::actions::call`, runs nothing, keeps a quote of exactly that call (signed, in this worker's state scope), and answers it in words, each entity with the name and area its backend reported (the id stays the part that binds): `lock.unlock on home-assistant:lock.front_door (Front door, in home-assistant:hallway)`. A call carrying a code (`code`, `pin`, `passcode`, `password`, or a key ending in `_code` or `_pin`) is refused before any quote: a quote and the gate's record would keep it. Set the default code of the lock or alarm in its backend instead.
2. `smart-home::actions::call-sensitive` takes the quote and those words, and acts in the person's name (`onBehalf: "acts_physically"`), on [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval): it runs the quoted call once, only after approval-gate keeps a receipt for a person's allow of exactly this call (this quote, these words, this agent session), and only while the quote is unused, unexpired, shows the same words and reaches the same entities. The person deciding reads the first line of the words from `smart-home::actions::call-sensitive::describe`, and all of them in the call. Everything else is refused:
   - `NeedsPersonApproval`: a hold still waiting, an allow rule, an "always allow" grant, full mode (none leaves a receipt), a call that came neither through the agent harness nor from approval-gate, or arrived without its caller's name, an allow of other arguments or in another session, or a receipt already spent;
   - `QuoteRefused`: a quote unknown, used, expired, showing other words, or whose scene or group holds something else now.

Put `smart-home::actions::call-sensitive` in approval-gate's `always_ask`, so the gate holds it for a person in every mode. Stock approval-gate keeps no receipts, so on an engine running it every such call is refused (`gate_without_receipts`) and nothing that needs a person runs.

### Playing a stored file without a person

A schedule, worker or agent can call `smart-home::media::play-from-storage` with a storage `bucket`, object `key` and list of `players`. It rejects addresses. Only a `continue` from [`plays-from-own-storage`](https://github.com/JustYannicc/iii-workers/tree/main/workers/rules) allows playback. The rule denies the call unless the bucket and every player are listed. A deny applies even to the agent harness, which can skip a hold.

The guard can refuse before the handler runs, including when the rules are unavailable. The handler returns `NotAllowed` if it sees no verdict or a continue from any other source, including a schedule's default or `runWhenRulesAway`. Both refusals point to the rule's settings.

Each player must also be an exception in Home’s `sensitive.withoutAsking` setting. Both lists in the storage rule start empty. Add the rule to the existing `rules` configuration, preserving the other settings. Choose a bucket that supports signed GET links and make sure the players can reach the storage endpoint.

```json
{
  "id": "rules",
  "value": {
    "rules": {
      "plays-from-own-storage": {
        "players": ["home-assistant:media_player.kitchen"],
        "buckets": ["briefings"]
      }
    }
  }
}
```

Home applies the same entity checks and safety floor as `smart-home::media::play` for `media_player.play_media`. The rule covers only the address. The media type and queue mode must still pass the usual data checks. An announcement needs a person by default. Home checks playback and any volume change before asking `storage::presignUrl` for a GET link, setting the volume and sending the link to the named players.

If a reported group member or a media player reached by playback or volume is missing from `players`, home refuses before signing or changing volume. It never adds players to the request. A backend may omit members, and a group can change after these checks. Check grouping before playing private audio.

The result gives the requested player ids and the link lifetime in minutes. It means the backend accepted the action. The wide event omits object names, player ids and the link. Anyone with the link can fetch the file until it expires. The backend and players receive it and may report it in their state.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

| Function | Does |
| --- | --- |
| `smart-home::backends::list` | The backends, whether each is connected and on this layer's contract |
| `smart-home::areas::list`, `smart-home::devices::list`, `smart-home::devices::get` | Floors, areas, devices with their entities |
| `smart-home::states::list`, `smart-home::states::get` | Current states with area, device, kind, device class, unit and attributes |
| `smart-home::actions::list` | Every action, its data, whether it answers, whether it always needs a person |
| `smart-home::actions::call` | An everyday action on entities, devices or areas; anything else fails with `Sensitive` |
| `smart-home::actions::ask` | Quotes an action that needs a person, in words; runs nothing |
| `smart-home::actions::call-sensitive` | Runs a quoted action once, when a person allowed exactly it |
| `smart-home::history` | State changes of entities over a window |
| `smart-home::image` | Takes a camera's or a vacuum map's current picture into iii's storage under a random key, checks its type and size, and answers its bucket, entity, key, type and size |
| `smart-home::image::link` | Returns a link that opens one picture for `pictures.minutes` minutes; anyone holding it can open it until then |
| `smart-home::scenes::list`, `smart-home::scenes::activate` | Scenes and what each sets |
| `smart-home::automations::list`, `smart-home::automations::run`, `smart-home::automations::enable` | Automations and scripts kept in a backend; they run with their conditions unless told to skip them |
| `smart-home::media::players`, `smart-home::media::play`, `smart-home::media::control` | What plays where; play a name, URI or address, or announce a clip; transport, volume, groups |
| `smart-home::media::play-from-storage` | Play a file from the person's own storage (bucket and key) on players, only where the rule `plays-from-own-storage` lists those players and that bucket |
| `smart-home::media::search`, `smart-home::media::browse` | Find what to play |
| `smart-home::vacuums::list`, `smart-home::vacuums::clean`, `smart-home::vacuums::command` | Vacuums and mowers: rooms, map, start, dock |
| `smart-home::appliances::list` | Programme, phase, minutes left and end time of washers, dryers, ovens |
| `smart-home::devices::pair`, `smart-home::cameras::stream`, `smart-home::automations::edit`, `smart-home::media::confirm`, `smart-home::appliances::start`, `smart-home::dashboards::edit`, `smart-home::addons::install`, `smart-home::backups::restore`, `smart-home::users::manage` | Each refuses with `NotPossible`: `reason` says why and `route` where a person does it instead. Each that would change something is declared as the change it would be: pairing a device (it joins the home's network), editing an automation, starting an appliance, and installing an add-on (software on the host) act in the world (`acts_physically`), restoring a backup (it replaces the whole home's setup) and managing users (it changes who else may use the home) administer (`administers`: no approval of one call bounds them, so they are never reachable through an agent, in agent-guard's default deny list and denied first in `iii-permissions.yaml`), and changing a dashboard reaches nobody else (`nobody_else`); those say why they refuse (`refuses`) and keep a describe line. Agents are offered only the two that read |
| `smart-home::on-change` | Event: an entity's state changed |

## Events

`smart-home::on-change` is a signal of the moment: raised only while observed, with an `event_id` for deduplication, it may be lost, as when an observer fails, the engine is busy, or a backend is reconnecting and reports nothing in that gap. A raise that fails is counted on the wide event with its code (`notRaised`, `notRaisedCodes`). The record is `smart-home::states::list` and `smart-home::history`: read the states again after a gap, never count on having seen every change.

## Adding a backend

```ts
import { implement } from "iii-effect";
import { CONTRACT, providerContracts } from "smart-home/provider";

const home = providerContracts("example");
export const infoLive = implement(home.info, () =>
  Effect.succeed({
    connected: true,
    contract: CONTRACT,
    entities: 0,
    reason: null,
    version: null,
  })
);
```

A backend serves every operation of the contract with its own ids:

- `info`, `areas::list`, `devices::list`, `states::list`, `actions::list`;
- `reach`, the facts the rules judge a call by;
- `act`, `history`, `media::search`, `media::browse`;
- `image`, which takes calls from the layer alone: start its handler with `yield* fromLayer()`, as `act` and `reach` do. The layer gives it a signed address; it PUTs the picture there and answers its type and size. The picture never crosses the engine.

Every list takes `cursor` and `limit` and answers `next_cursor` (null on the last page). `act` and `image` refuse a call with a field they do not take, and say which, so install smart-home and its backends together: an older backend refuses a field only a newer smart-home knows. A backend reports each state change to `smart-home::changes::report`; the layer takes the backend's name from the calling worker, as the engine names it, never from the payload, and refuses a report from a worker that serves no backend. `smart-home::backends::list` shows it at once. The layer uses only a backend whose `info` answers the `CONTRACT` it speaks, and lists the others with the reason.

A backend's name is its worker's name, and an engine runs one worker per name, so an engine has one backend of each kind: one `home-assistant`, for instance.

What the layer relies on, which every backend does:

- **Only the layer may act or read.** Every operation, `act`, `reach`, `image` and each read, starts with `yield* fromLayer()` and refuses any caller but the worker `smart-home`, read from the invocation (`CurrentInvocation`), never the payload, so a call cannot go around the rules by calling the backend directly. That check is a name: the engine's name for the calling worker. While `smart-home` is not running, another process the engine lets in (a worker of the same user, say) can register as `smart-home` and pass it; it holds as far as the engine's workers are trusted to be who they say. `act` is `onBehalf: "acts_physically"` with `approvedBy: "smart-home::actions::call-sensitive"`: the layer judged the call everyday or asked the person, so the backend asks nobody, and `pnpm check:worker` holds its handler to start with `yield* fromLayer()`. Agents are denied `<backend>::*` as well: agent-guard denies `*::home::*` by default.
- **Only the layer may request an image.** `image` also starts with `yield* fromLayer()`: it PUTs the picture to the signed address the layer gives it, so a direct caller cannot choose where the backend sends a camera's picture. It is a write (`onBehalf: "nobody_else"`): the picture goes to the person's own storage, at the address `smart-home` signed.
- **What was judged is what runs.** `reach` marks each entity the call's target itself resolves to (`targeted`); a group's or a scene's members and a script run by name are reported to be judged only. The layer sends `act` an entity target as it was named, and an area or a device as the `targeted` entities `reach` resolved it to, by id, so the backend never resolves it again into something the layer did not judge. A quote keeps those entities: the person's allow covers what was in the area when they were asked. A backend that serves a contract before 2 does not report `targeted`, and the layer does not use it.
- **`reach` reports everything a call reaches**, each entity the call names included, with the members of groups and scenes and the other players of a speaker group. An entity whose effect the backend cannot see through (a script, an automation, a template entity, a scene from an integration) is reported `opaque`, and the layer treats opaque as sensitive. What it leaves out needs a person. A backend that cannot tell whether an entity stands behind another (`hidden`), what shares its device (`siblings`) or what an action runs (`opaque`), as a protocol that reports none of it, reports every entity it reaches `opaque`: every call through it then needs a person, which is the right answer when nothing can be judged.
- **Ids are plain parts**, as above, in everything it answers.

### On the wire

A backend in another language serves the same function ids with the same request and response schemas (`iii call engine::functions::info` shows them). It fails a call by failing its invocation with a message that is one JSON object:

```json
{
  "iii-effect": 1,
  "origin": "<the function id that failed>",
  "failure": { "_tag": "NotFound", "id": "light.nowhere", "kind": "entity" }
}
```

`failure` is one of:

- `{ "_tag": "Unavailable", "reason": "…" }`: the backend cannot reach its home;
- `{ "_tag": "NotFound", "id": "…", "kind": "area" | "device" | "entity" | "action" }`;
- `{ "_tag": "Refused", "reason": "…" }`: the home refused what was asked;
- `{ "_tag": "BackendFailed", "backend": "<its name>", "code": "<its own code, snake_case>", "reason": "…" }`: anything else, in the backend's own terms.

The layer passes each on to its caller with the backend's ids made layer ids. Any other failure reaches the caller as `Unavailable`. A backend that sent an action and got no answer says in its `reason` that it may have happened (`MAY_HAVE_HAPPENED` from `smart-home/errors`), since the caller must look before trying again. The layer says the same where an action ran and only the state after it could not be read, and, with several backends, on which it ran.

`withHome(providers)` from `smart-home/testing` serves the layer on a test worker, so a backend's tests call `smart-home::…` against its real providers.

## What a person can do, and how

Every cell names a function. Those in the last two columns refuse with `NotPossible`, saying where a person does it instead or why nothing can.

| What a person does at home | Through an API (function) | Needs another route | Not possible |
| --- | --- | --- | --- |
| See rooms, devices, sensors | `smart-home::areas::list`, `smart-home::devices::list`, `smart-home::devices::get`, `smart-home::states::list`, `smart-home::states::get` |  |  |
| Switch, dim and set lights, heating, blinds, fans | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` once approved, or `smart-home::actions::call` for exceptions |  |  |
| Unlock a door, start an oven, open a garage, send a message | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` once a person allows it |  |  |
| See when something happened | `smart-home::history` |  |  |
| Start something when the washer finishes | `smart-home::on-change` |  |  |
| See an appliance's programme and time left | `smart-home::appliances::list` |  | `smart-home::appliances::start`: a programme the appliance was not armed for remotely |
| Run, switch on or off scenes, automations, scripts | `smart-home::scenes::list`, `smart-home::scenes::activate`, `smart-home::automations::list`, `smart-home::automations::run`, `smart-home::automations::enable` | `smart-home::automations::edit`: create or edit them in the backend's own interface or MCP server |  |
| What plays where; play, pause, volume, group | `smart-home::media::players`, `smart-home::media::play`, `smart-home::media::control` |  |  |
| Play a stored file (a briefing) on named players by itself, on a schedule or for an agent | `smart-home::media::play-from-storage`, on exempt players, where the person listed the players and the bucket in the rule `plays-from-own-storage` |  |  |
| Find music to play | `smart-home::media::search`, `smart-home::media::browse` |  |  |
| Announce a clip over the music | `smart-home::media::play` with `announce` (the backend accepted it) | `smart-home::media::confirm`: confirmed playback needs a worker on the home network that hears the speaker |  |
| Start, send home and map a vacuum, and its own room or zone commands | `smart-home::vacuums::list`, `smart-home::vacuums::clean`, `smart-home::vacuums::command`, `smart-home::image`, `smart-home::image::link`; a robot's own commands through `smart-home::actions::ask` and `smart-home::actions::call-sensitive` |  |  |
| See a camera's picture | `smart-home::image`, then `smart-home::image::link` with its key | `smart-home::cameras::stream`: a live stream, in the backend's own interface |  |
| Pair a new device |  | `smart-home::devices::pair`: the backend's own interface takes over | `smart-home::devices::pair`: someone presses pair on the device |
| See which backends answer | `smart-home::backends::list` |  |  |
| See energy use | `smart-home::states::list` (energy, power, gas and water sensors, by device class), `smart-home::history` |  |  |
| See who is home | `smart-home::states::list` (`person`, `device_tracker`), `smart-home::history`, `smart-home::on-change` |  |  |
| Send a notification | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` (`notify.*`: a message to someone always needs a person) |  |  |
| Ask the voice assistant | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` (`conversation.process`: a spoken command may do anything) |  |  |
| Arrange a dashboard |  | `smart-home::dashboards::edit`: the backend's own interface |  |
| Start, stop or restart an add-on; install one | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` | `smart-home::addons::install`: install, remove or configure in the backend's own interface |  |
| Take a backup; restore one | `smart-home::actions::ask`, then `smart-home::actions::call-sensitive` | `smart-home::backups::restore`: restore in the backend's own interface |  |
| Manage who may use the home |  | `smart-home::users::manage`: the backend's own interface |  |

Through an API: 19 rows. Another route: 8. Not possible: 2.

## Showing the home in a view

A floor plan or a 3D model owns its geometry and takes everything live from here:

- **Where things are.** `smart-home::areas::list` gives floors and areas. The view keeps a file mapping its rooms and objects to these ids.
- **What they show.** The view calls `smart-home::states::list` once, then follows `smart-home::on-change`, filtered on the entities it draws. Kind, device class, state, unit and attributes say how to draw each.
- **What they do.** A click calls `smart-home::actions::call`, or the shortcut for its kind. A `Sensitive` answer is the cue to ask the person first.

## Permissions

`iii-permissions.yaml` lets agents read the home and request changes, because every acting function refuses on its own what the `sensitive` setting does not let through. `smart-home::actions::call-sensitive` is left out, so the gate holds it, and so are the writes that only refuse. Backends' `<backend>::home::*` functions and `smart-home::changes::report` are denied to agents: only the layer and backends call them.

**Reads are open to agents; who is home is not among them.** `smart-home::states::list`, `smart-home::states::get` and `smart-home::history` answer every entity but those of the kinds `withheld` names, `person.*` and `device_tracker.*` by default ([who is home](#who-is-home-is-not-handed-out)). Emptying `withheld` lets an agent read who is home, where a tracked phone is, and when each came and went; leave this worker out of an agent's reach before doing that where it is too much.

`smart-home::image` and `smart-home::image::link` are allowed: `smart-home::image` puts a camera's current picture into storage, and `smart-home::image::link` hands whoever calls it, an agent included, a link that anyone holding it can open for `pictures.minutes` minutes. What a camera sees goes where that link goes.

`smart-home::media::play-from-storage` is allowed too: it refuses on its own unless the rule `plays-from-own-storage` lists the players and the bucket, and it hands the agent no link.

## What it keeps

Pictures live in the machine's `HOME_PICTURES_BUCKET` (default `home`) under random `pictures/<uuid>` keys. The worker records each key, bucket, put time and the entity pictured in its `home` state scope. `smart-home::image` checks the stored content type and size, then `smart-home::image::link` returns a signed link only for a recorded picture within `pictures.minutes`; anyone holding it can open that picture until the link expires. A picture of an entity of a `withheld` kind opens no more. A cron job runs every minute and deletes only recorded pictures older than `pictures.minutes`, then removes their records. Everything else, the backends hold. Every function's input and output stays out of the engine's traces, because states say who is home and what is open. A wide event says what kind of thing a call acted on and how many, never an id (`lock: 1`, never `lock.front_door`), and never an action's `data`, which may be a door code.
