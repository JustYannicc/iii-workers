import { readFileSync } from "node:fs"; import { chromium } from "playwright";
const b = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
const errors = [];
for (const [name, width, colorScheme] of [["phone", 390, "dark"], ["desk", 900, "light"]]) {
  const p = await b.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, colorScheme }); p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.goto("file://" + process.cwd() + "/voices.html");
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const clips = await p.evaluate(async () => { const out = []; for (const l of ["en", "de"]) for (const v of DATA[l]) { const a = new Audio(v.src); await new Promise((ok, no) => { a.onloadedmetadata = ok; a.onerror = () => no(new Error(l + v.n)) }); out.push(Math.abs(a.duration - v.secs) < 0.3) } return [out.length, out.every(Boolean)] });
  await p.getByRole("button", { name: "Play English 2" }).click(); await p.waitForTimeout(1500);
  const plays = await p.evaluate(() => [sound.currentTime.toFixed(1), sound.playbackRate, sound.paused]);
  await p.getByRole("button", { name: "Play German 3" }).click(); await p.waitForTimeout(700);
  const second = await p.evaluate(() => [now.lang + now.v.n, sound.playbackRate, document.querySelectorAll(".plays").length]);
  const locked = await p.locator("#show").isDisabled();
  await p.locator(".take").nth(3).click(); await p.locator(".take").nth(14).click();
  const before = await p.locator(".name").allTextContents();
  await p.screenshot({ path: `voices-${name}.png` });
  await p.locator("#show").click(); await p.waitForTimeout(100);
  const after = await p.locator(".name").allTextContents();
  await p.screenshot({ path: `voices-${name}-names.png`, fullPage: true });
  await p.reload(); const kept = await p.locator("#answer").textContent();
  console.log(name, { wide, clips, plays, second, locked, hidden: before.every((t) => t === ""), named: after.filter(Boolean).length, kept });
  await p.close();
}
// Is "Katja" Tanja? Both said the same sentence: how alike are the two sounds, against two different voices?
const p = await b.newPage(); const d = Object.fromEntries(["Katja", "Tanja", "Christoph"].map((n) => [n, readFileSync(`clips/who-${n}.mp3`).toString("base64")]));
console.log(await p.evaluate(async (d) => {
  const ctx = new OfflineAudioContext(1, 1, 24000), s = {};
  for (const [n, x] of Object.entries(d)) s[n] = (await ctx.decodeAudioData(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)).buffer)).getChannelData(0);
  const like = (a, b) => { let best = 0; for (let k = -2400; k <= 2400; k++) { let ab = 0, aa = 0, bb = 0; for (let i = 4000; i < Math.min(a.length, b.length) - 4000; i += 2) { const x = a[i], y = b[i + k]; ab += x * y; aa += x * x; bb += y * y } best = Math.max(best, ab / Math.sqrt(aa * bb)) } return +best.toFixed(3) };
  return { samples: Object.fromEntries(Object.entries(s).map(([n, x]) => [n, x.length])), KatjaTanja: like(s.Katja, s.Tanja), KatjaChristoph: like(s.Katja, s.Christoph) };
}, d));
console.log("errors", errors); await b.close(); if (errors.length) process.exit(1);
