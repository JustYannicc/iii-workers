// What a plug, a button, a fan or a lamp is called that opens or heats something. Only a hint: it adds
// to what a question names (question.ts), and decides nothing else. Names come as one word after
// another, without accents (`gartentur_vorne`), in English and German.

const OPENING_WORDS = new Set([
  "barrier",
  "einfahrt",
  "gate",
  "gates",
  "lock",
  "locks",
  "schloss",
  "schranke",
  "unlock",
]);
// Whole words that end so: Gartentür, Balkontüre, Haustueren, Hoftor, Tiefgarage.
const OPENING =
  /(?:doors?|doorlock|garagen?|openers?|oe?ffner|tue?r(?:en?|schloss)?|tore?s?)$/u;
// And those that end so by chance.
const NO_OPENING =
  /^(?:out|in)doors?$|(?:adap|ak|ac|detek|detec|dok|doc|fak|fac|genera|humidifica|indika|indica|kondensa|condensa|moni|mo|projek|projec|refrigera|reflek|reflec|regula|sek|sec|sta|trak|trac|transforma|ventila|radia)tore?s?$|(?:arma|kul|minia|na|repara|signa|struk|tasta|tempera|tex)tur(?:en)?$|(?:adven|agricul|aper|arma|cap|crea|cul|fea|fix|frac|fu|furni|ges|lec|litera|minia|mix|mois|na|over|pas|pic|pos|sculp|signa|struc|tempera|tex|ven)tures?$|^(?:re)?stores?$/u;
// What drives a door or a gate, written as one word with it: Tormotor, Türsummer, Garagenantrieb.
const DRIVE =
  /(?:motor|aktuator|aktor|antrieb|kontakt|relais|relay|schalter|schliesser|steuerung|summer|taster)$/u;

const VALVE = /(?:valves?|ventile?|hahn)$/u;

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

/** Whether a name says that it heats or cooks. */
export const saysHeats = (name: string) =>
  wordsOf(name).some((word) => HEATING_WORDS.has(word) || HEATING.test(word));
