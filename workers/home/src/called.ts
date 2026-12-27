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
  "valve",
  "valves",
]);
// Whole words that end so: Gartentür, Haustueren, Hoftor, Tiefgarage, Wasserventil, Gashahn.
const OPENING =
  /(?:doors?|doorlock|garagen?|openers?|oe?ffner|tue?r(?:en|schloss)?|tore?s?|ventile?|hahn)$/u;
// And those that end so by chance.
const NO_OPENING =
  /^(?:out|in)doors?$|(?:adap|ak|ac|detek|detec|dok|doc|fak|fac|genera|humidifica|indika|indica|kondensa|condensa|moni|mo|projek|projec|refrigera|reflek|reflec|regula|sek|sec|sta|trak|trac|transforma|ventila|radia)tore?s?$|(?:arma|kul|minia|na|repara|signa|struk|tasta|tempera|tex)tur(?:en)?$|^(?:re)?stores?$/u;

const HEATING_WORDS = new Set([
  "airfryer",
  "cooker",
  "cooktop",
  "fireplace",
  "fritteuse",
  "fryer",
  "grill",
  "heating",
  "hob",
  "iron",
  "kamin",
  "kettle",
  "kiln",
  "kochfeld",
  "microwave",
  "mikrowelle",
  "sauna",
  "stove",
  "therme",
  "toaster",
]);
// Heater, Bodenheizung, Heizlüfter, Backofen, Wasserkocher, Durchlauferhitzer, Bügeleisen.
const HEATING =
  /heiz|(?:heaters?|radiators?|boilers?|ofen|ovens?|herd|kocher|erhitzer|bue?geleisen)$/u;

// A child lock keeps a hand off the buttons: it opens nothing.
const BUTTON_LOCK =
  /(?:child|key|kinder|tasten)_?(?:locks?|sicherung|sperre)/gu;

const wordsOf = (name: string) =>
  name.replaceAll(BUTTON_LOCK, "").split("_").filter(Boolean);

/** Whether a name says that it opens, closes or locks something. */
export const saysOpens = (name: string) =>
  wordsOf(name).some(
    (word) =>
      OPENING_WORDS.has(word) || (OPENING.test(word) && !NO_OPENING.test(word))
  );

/** Whether a name says that it heats or cooks. */
export const saysHeats = (name: string) =>
  wordsOf(name).some((word) => HEATING_WORDS.has(word) || HEATING.test(word));
