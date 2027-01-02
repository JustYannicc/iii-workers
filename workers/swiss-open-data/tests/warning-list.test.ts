import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

import { WarningEvent, warnings } from "../src/contracts.ts";
import { alertOf, listedWarnings } from "../src/warning-xml.ts";
import { watchOnce } from "../src/watch.ts";
import { run, success } from "./stand-in.ts";
import type { Answer, Sent } from "./stand-in.ts";

const KLOSTERS = "46.8,9.8 46.9,9.8 46.9,9.95 46.8,9.95 46.8,9.8";
const BERN = "46.9,7.4 47.0,7.4 47.0,7.5 46.9,7.5 46.9,7.4";
const AT_KLOSTERS = { latitude: 46.85, longitude: 9.88 };

interface Made {
  readonly number: number;
  readonly level: number;
  readonly polygon?: string;
  readonly expires?: string;
}

const COLORS = ["Green", "Yellow", "Orange", "Red"];
const pageOf = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const EXPIRES = "2099-12-31T23:00:00+00:00";

const entry = ({ expires = EXPIRES, level, number, polygon = BERN }: Made) => `
  <entry>
    <cap:polygon>${polygon}</cap:polygon>
    <cap:areaDesc>Region ${number} &amp; more</cap:areaDesc>
    <cap:event>Road icing ${level}</cap:event>
    <cap:expires>${expires}</cap:expires>
    <cap:message_type>Alert</cap:message_type>
    <cap:identifier>warning-${number}</cap:identifier>
    <link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland/${pageOf(number)}"/>
    <title>${COLORS[level - 1]} Snow-ice Warning issued for Switzerland</title>
  </entry>`;
const listOf = (made: readonly Made[]) =>
  `<?xml version="1.0"?>\n<feed xmlns:cap="x">${made.map(entry).join("")}\n</feed>\n`;

const infoXml = (language: string, { level, number, polygon = BERN }: Made) => `
  <info>
    <language>${language}</language>
    <event>${language === "de" ? "Strassenglätte" : "Road icing"} ${level}</event>
    <severity>Moderate</severity>
    <certainty>Likely</certainty>
    <onset>2026-12-30T11:00:00+00:00</onset>
    <expires>${EXPIRES}</expires>
    <senderName>MeteoSwiss</senderName>
    <headline>Icy &lt;roads&gt;</headline>
    <description>Drive carefully (${language})</description>
    <parameter><valueName>awareness_level</valueName><value>${level}; yellow; Moderate</value></parameter>
    <area>
      <areaDesc>Region ${number} &amp; more</areaDesc>
      <polygon>${polygon}</polygon>
      <altitude>0.0</altitude>
      <ceiling>${number % 2 === 0 ? "3000" : "800.0"}</ceiling>
    </area>
  </info>`;
const page = (made: Made) =>
  `<?xml version="1.0"?>\n<alert>\n  <identifier>warning-${made.number}</identifier>${infoXml("en", made)}${infoXml("de", made)}\n</alert>\n`;

/** The same warning as the whole feed has it. */
const inFeed = (made: Made) => ({ alert: alertOf(page(made)) });

const POINTS = [
  "point_id;point_type_id;station_abbr;postal_code;point_name;point_type_de;point_type_fr;point_type_it;point_type_en;point_height_masl;point_coordinates_lv95_east;point_coordinates_lv95_north;point_coordinates_wgs84_lat;point_coordinates_wgs84_lon",
  "725000;2;;7250;Klosters;P;P;P;P;1191.0;0;0;46.87;9.88",
].join("\n");

type Asked = "list" | "page" | "whole" | "points";
const whatOf = ({ url }: Sent): Asked => {
  if (url.pathname.startsWith("/feeds/")) {
    return "list";
  }
  if (url.pathname.endsWith("/feeds-switzerland")) {
    return "whole";
  }
  return url.hostname === "feeds.meteoalarm.org" ? "page" : "points";
};

/** MeteoAlarm with these warnings, some of its answers replaced. */
const meteoAlarm =
  (made: readonly Made[], instead: Partial<Record<Asked, Answer>> = {}) =>
  (sent: Sent): Answer | undefined => {
    const what = whatOf(sent);
    const other = instead[what];
    if (other !== undefined) {
      return other;
    }
    if (what === "points") {
      return { latin1: true, text: POINTS };
    }
    if (what === "list") {
      return { text: listOf(made) };
    }
    if (what === "whole") {
      return { json: { warnings: made.map(inFeed) } };
    }
    const one = made.find(({ number }) =>
      sent.url.pathname.endsWith(pageOf(number))
    );
    return one === undefined ? undefined : { text: page(one) };
  };
const asked = (sent: readonly Sent[]) => sent.map(whatOf);

const TWO: readonly Made[] = [
  { level: 2, number: 1, polygon: KLOSTERS },
  { level: 3, number: 2 },
];

test("a place's warnings come from the short list and their own pages, never from the whole feed", async () => {
  const { result, sent } = await run(
    call(warnings, { language: "de", near: AT_KLOSTERS }),
    meteoAlarm(TWO)
  );
  const answer = success(result);
  assert.deepEqual(asked(sent), ["list", "page"]);
  const [warning, ...others] = answer.warnings;
  assert.deepEqual(others, []);
  assert.equal(warning?.event, "Strassenglätte 2");
  assert.equal(warning.headline, "Icy <roads>");
  assert.equal(warning.area, "Region 1 & more");
  assert.equal(warning.description, "Drive carefully (de)");
  assert.equal(warning.color, "yellow");
  assert.equal(warning.below_meters, 800);
  assert.equal(answer.total, 1);
});

test("the short list and the whole feed give the same answer", async () => {
  const ask = call(warnings, { texts: true });
  const [short, whole] = await Promise.all([
    run(ask, meteoAlarm(TWO)),
    run(ask, meteoAlarm(TWO, { list: { status: 503, text: "busy" } })),
  ]);
  assert.deepEqual(asked(short.sent).includes("whole"), false);
  assert.deepEqual(asked(whole.sent).includes("whole"), true);
  const { read_at: _, ...one } = success(short.result);
  const { read_at: __, ...other } = success(whole.result);
  assert.deepEqual(one, other);
  // No upper limit is said where MeteoSwiss's is above every village.
  assert.equal(one.warnings[0]?.below_meters, null);
});

test.each<[string, Partial<Record<Asked, Answer>>]>([
  ["is empty", { list: { text: listOf([]) } }],
  ["ends early", { list: { text: listOf(TWO).slice(0, -12) } }],
  [
    "names a level nobody knows",
    { list: { text: listOf(TWO).replace("Yellow", "Purple") } },
  ],
  ["is no list", { list: { text: "<html>moved</html>" } }],
  ["leads to a page that is gone", { page: { status: 404, text: "gone" } }],
  ["leads to a page in another form", { page: { text: "<alert></alert>" } }],
])("the whole feed is read when the short list %s", async (_, instead) => {
  const { result, sent } = await run(
    call(warnings, { near: AT_KLOSTERS }),
    meteoAlarm(TWO, instead)
  );
  assert.equal(success(result).warnings[0]?.id, "warning-1");
  assert.equal(asked(sent).filter((each) => each === "whole").length, 1);
});

test("level 1 is asked of the whole feed, which alone is known to have it", async () => {
  const { result, sent } = await run(
    call(warnings, { minimum_level: 1, near: AT_KLOSTERS }),
    meteoAlarm(TWO)
  );
  assert.equal(success(result).total, 1);
  assert.deepEqual(asked(sent), ["whole"]);
});

test("many warnings are one request for the whole feed, not one each", async () => {
  const many = Array.from({ length: 90 }, (_, number) => ({
    level: 2,
    number,
  }));
  const few = await run(call(warnings, {}), meteoAlarm(many));
  assert.equal(asked(few.sent).filter((each) => each === "page").length, 50);
  assert.equal(success(few.result).total, 90);
  const all = await run(call(warnings, { limit: 500 }), meteoAlarm(many));
  assert.deepEqual(asked(all.sent), ["list", "whole"]);
  assert.equal(success(all.result).warnings.length, 90);
});

test("what is left out is named in the language asked, and expired warnings are not counted", async () => {
  const { result } = await run(
    call(warnings, { language: "de", limit: 1 }),
    meteoAlarm([
      ...TWO,
      { expires: "2020-01-01T00:00:00+00:00", level: 4, number: 3 },
    ])
  );
  assert.equal(success(result).total, 2);
  assert.deepEqual(success(result).left_out, [
    { event: "Strassenglätte 2", level: 2, regions: 1 },
  ]);
});

test("the watch reads the short list, tells of what is new there, and looks at the whole feed every six hours", async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const state = memoryState();
  const tick = async (made: readonly Made[], minutes = 30) => {
    vi.setSystemTime(Date.now() + minutes * 60_000);
    const { raised, result, sent } = await run(
      watchOnce(false),
      meteoAlarm(made),
      { watch_disruptions_minutes: 0, watch_warnings_minutes: 30 },
      { state }
    );
    success(result);
    return {
      asked: asked(sent).filter((each) => each !== "points"),
      told: raised.map(({ payload }) =>
        Schema.decodeUnknownSync(WarningEvent)(payload)
      ),
    };
  };
  const [klosters, bern] = TWO;
  assert.ok(klosters !== undefined && bern !== undefined);
  const first = await tick([bern]);
  assert.deepEqual(first, { asked: ["whole"], told: [] });

  const second = await tick([bern, klosters]);
  assert.deepEqual(second.asked, ["list", "page"]);
  assert.deepEqual(
    second.told.map(({ id, postcodes }) => [id, postcodes]),
    [["warning-1", ["7250"]]]
  );

  assert.deepEqual(await tick([bern, klosters]), { asked: ["list"], told: [] });
  // One the list leaves out for a while is not told again when it is back.
  assert.deepEqual(await tick([klosters]), { asked: ["list"], told: [] });
  assert.deepEqual(await tick([bern, klosters]), { asked: ["list"], told: [] });
  const later = await tick([bern, klosters], 6 * 60);
  assert.deepEqual(later, { asked: ["whole"], told: [] });
});

test("XML's own spellings of characters are read", () => {
  const spelled = listOf([{ level: 2, number: 1 }]).replace(
    "Region 1 &amp; more",
    "Z&#252;rich &#x26; &quot;See&quot; &unknown;"
  );
  assert.equal(listedWarnings(spelled)?.[0]?.area, 'Zürich & "See" &unknown;');
});

test.each([
  ["Warning valid above 1200 m a.s.l.", 1200],
  ["Warning valid above 300 m a.s.l.", 400],
  ["Expected amounts: above 1500 m a.s.l. 30 cm", 400],
])("the greater of a warning's two heights counts: %s", async (said, above) => {
  const made = { level: 3, number: 1, polygon: KLOSTERS };
  const text = page(made)
    .replaceAll("<altitude>0.0<", "<altitude>400.0<")
    .replace("Drive carefully (en)", `- ${said}`);
  const { result } = await run(
    call(warnings, { language: "de", near: AT_KLOSTERS }),
    meteoAlarm([made], { page: { text } })
  );
  const [warning] = success(result).warnings;
  assert.equal(warning?.description, "Drive carefully (de)");
  assert.equal(warning.above_meters, above);
});
