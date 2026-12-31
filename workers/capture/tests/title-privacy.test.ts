import assert from "node:assert/strict";

import { test } from "vitest";

import { mayHoldSecret } from "../src/title-privacy.ts";

// Every key and password here is made up, and put together so that no scanner takes it for one.
const made = (...parts: readonly string[]) => parts.join("");

test.each([
  "The Wi-Fi password at the hut is edelweiss",
  "Das WLAN-Passwort im Ferienhaus ist enzian",
  "Mein Kennwort fürs Archiv nicht vergessen",
  "le mot de passe du chalet est marmotte",
  "PIN der neuen Karte ist vier acht zwei neun",
  "Seed phrase of the old wallet is in the blue book",
  "Türcode 4711 beim Seiteneingang benutzen",
  "The code for the parcel box is 482 913",
  "Der Code für das Schliessfach im Bahnhof, das grosse links hinten, ist 90210",
  "Card 4000 0000 0000 0002 expires next summer",
  "try Edelweiss!7 or the other one for the archive",
  made("use sk-", "a1b2c3d4e5f6a7b8c9d0 for the test shop"),
  made("deadbeef", "0123456789abcdef is what it printed"),
  made("-----BEGIN ", "OPENSSH PRIVATE KEY----- and the rest"),
  made("Kalender-App: abcd ", "efgh ijkl mnop"),
])("kept here: %s", (text) => {
  assert.equal(mayHoldSecret(text), true);
});

test.each([
  "Plan the Alpine route for the long weekend in June",
  "Steuererklärung für 2025 bis Ende März vorbereiten",
  "Am 14.02.2027 um 18:30 mit Kim ins Kino, Reihe 7",
  "Ask Kim (kim@example.com) about the 3.5% offer!",
  "dass wenn kein Schnee liegt, fahren wir nach Italien",
  "Idea: a spinning wheel that shows the weather, pinned to the wall",
  "Ask Kim for a code review before the release",
  "Der Schlüssel zum Erfolg ist ein guter Plan",
  "自転車の修理を来週までに終わらせること、部品も注文する",
])("may be titled: %s", (text) => {
  assert.equal(mayHoldSecret(text), false);
});
