// What a plug, a button, a fan or a lamp is called that opens or heats something. Only a hint: it adds
// to what a question names (question.ts) and to the lights and fans that ask in spite of an exception
// (sensitive.ts), and lets nothing through. Names come as one word after
// another, without accents (`gartentur_vorne`), in English and German.

const OPENING_WORDS = new Set([
  "barrier",
  "einfahrt",
  "gate",
  "gates",
  "lock",
  "locks",
  "riegel",
  "schloss",
  "schranke",
  "unlock",
  "verriegelung",
]);
// Whole words that end so: Gartentür, Balkontüre, Haustueren, Hoftor, Tiefgarage.
const OPENING =
  /(?:doors?|doorlock|garagen?|openers?|oe?ffner|pforten?|tue?r(?:en?|schloss)?|tore?s?)$/u;
// And those that end so by chance.
const NO_OPENING =
  /^(?:out|in)doors?$|(?:adap|ak|ac|detek|detec|dok|doc|fak|fac|genera|humidifica|indika|indica|kondensa|condensa|moni|mo|projek|projec|refrigera|reflek|reflec|regula|sek|sec|sta|trak|trac|transforma|ventila|radia)tore?s?$|(?:arma|kul|minia|na|repara|signa|struk|tasta|tempera|tex)tur(?:en)?$|(?:adven|agricul|aper|arma|cap|crea|cul|fea|fix|frac|fu|furni|ges|lec|litera|minia|mix|mois|na|over|pas|pic|pos|sculp|signa|struc|tempera|tex|ven)tures?$|^(?:re)?stores?$/u;
// What drives, locks or switches a thing, written as one word with it: Tormotor, Türsummer,
// Türverriegelung, Ofenschalter, Saunarelais.
const DRIVE =
  /(?:motor|(?:schalt)?(?:aktuator|aktor)|antrieb|kontakt|oe?ffnung|relais|relay|(?:ver)?riegel(?:ung)?|schalter|schliesser|steckdose|stecker|steuerung|summer|taster)$/u;

const VALVE = /(?:valves?|ventile?|hahn)$/u;
// What a valve holds back when it is the home's and not a radiator's: Main water valve, Gasventil.
const SUPPLY =
  /wae?sser|water|absperr|shut_?off|(?:^|_)mains?_?valve|haupt_?(?:hahn|ventil)|(?:^|_)(?:erd)?gas(?:_|$|haupt|hahn|valve|ventil)/u;

const HEATING_WORDS = new Set([
  "airfryer",
  "coffee",
  "cooker",
  "cooktop",
  "fireplace",
  "fritteuse",
  "fryer",
  "grill",
  "heating",
  "hob",
  "hotplate",
  "iron",
  "kamin",
  "kettle",
  "kiln",
  "kochfeld",
  "microwave",
  "mikrowelle",
  "sauna",
  "steamer",
  "stove",
  "therme",
  "toaster",
]);
// Heater, Bodenheizung, Heizlüfter, Kaffeemaschine, Backofen, Wasserkocher, Durchlauferhitzer,
// Herdplatte, Dampfgarer, Bügeleisen.
const HEATING =
  /heiz|^(?:espresso|kaffee)|(?:heaters?|radiators?|boilers?|ofen|ovens?|herd|kocher|erhitzer|(?:herd|koch|wae?rme)platten?|garer|(?:bue?gel|waffel)eisen)$/u;

// A heater and nothing else, for a light, which can be named for the stove it hangs over or the
// boiler room it is in: Infrarotheizung, Heizstrahler, Patio heater, Heat lamp.
const HEATER =
  /heiz(?!(?:ungs?)?(?:keller|rae?um))|heaters?$|^heat(?:ing)?$|radiators?$|^infrarot(?:lampe|panel|strahler)|^wae?rme(?:lampe|strahler)/u;

// What a lamp is called: Front door light, Haustür Licht, Kaminlampe, Einfahrtsleuchte. A skylight is a
// window, and a heat lamp heats.
const LAMP =
  /(?:(?<!sky)lights?|lighting|lamps?|licht(?:er)?|lampen?|leuchten?|bulbs?|spots?|strahler|chandeliers?)$|^leds?$/u;
const HEAT_LAMP = /heat_?(?:lamp|light)s?/gu;
// Where a lamp hangs that is not what heats there: Coffee table, Kaffeetisch, Heizraum, Boiler room.
const PLACE =
  /(?:tisch|table|room|rae?ume?|keller|zimmer|ecke|corner|nische|regal|shelf)$/u;

// A child lock keeps a hand off the buttons: it opens nothing.
const BUTTON_LOCK = /(?:child|kinder|tasten)_?(?:locks?|sicherung|sperre)/gu;

/** The words of a name; a number ends one, as in `tur1`. */
const wordsOf = (name: string) =>
  name
    .replaceAll(BUTTON_LOCK, "")
    .split(/[_0-9.]+/u)
    .filter(Boolean);

const isOpening = (word: string) =>
  OPENING_WORDS.has(word) || (OPENING.test(word) && !NO_OPENING.test(word));

/** Whether a name says that it opens, closes or locks a door or a gate. */
export const saysOpens = (name: string) =>
  wordsOf(name).some(
    (word) => isOpening(word) || isOpening(word.replace(DRIVE, ""))
  );

/** Whether a name says that it is a valve. */
export const saysValve = (name: string) =>
  wordsOf(name).some(
    (word) => VALVE.test(word) || VALVE.test(word.replace(DRIVE, ""))
  );

/** Whether a name says that it is a valve of the home's water or gas, not of a radiator. */
export const saysSupply = (name: string) =>
  saysValve(name) && SUPPLY.test(name);

const isHeating = (word: string) =>
  HEATING_WORDS.has(word) || HEATING.test(word);

/** Whether a name says that it heats or cooks. */
export const saysHeats = (name: string) =>
  wordsOf(name).some(
    (word) => isHeating(word) || isHeating(word.replace(DRIVE, ""))
  );

/** Whether a light's name says that it is a heater: on a dimmer, an infrared one is a light. */
export const saysHeater = (name: string) =>
  wordsOf(name).some((word) => HEATER.test(word));

/** Whether a name says that it is a lamp, and not one that heats. */
const saysLamp = (name: string) =>
  wordsOf(name.replaceAll(HEAT_LAMP, "")).some(
    (word) => LAMP.test(word) && !HEATER.test(word)
  );

/**
 * Whether the name of a light that only goes on and off says that it is no lamp, but the relay of a
 * door, a valve or something that heats. What calls itself a lamp is one, unless it is a heater.
 */
export const saysRelay = (name: string) =>
  saysHeater(name) ||
  (!saysLamp(name) &&
    (saysOpens(name) ||
      saysValve(name) ||
      (saysHeats(name) && !wordsOf(name).some((word) => PLACE.test(word)))));

/** Whether the name of a light's or a fan's device says that it is no lamp, but a door, a gate, a valve
 * of the home's water or gas, or a heater. A stove or a sauna can have a lamp of its own. */
export const saysGuardedDevice = (name: string) =>
  saysHeater(name) ||
  (!saysLamp(name) && (saysOpens(name) || saysSupply(name)));

/** Whether a name on a heater's device says that it is a heater, and not that heater's own light. */
export const saysOwnHeater = (name: string) =>
  saysHeater(name) && !saysLamp(name);
