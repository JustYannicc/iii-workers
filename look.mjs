// Turns the browser test into one that says how much the page was sent, and goes on where an older worker sends all.
import { readFileSync, writeFileSync } from 'node:fs'
let s = readFileSync('e2e/long-results.spec.ts', 'utf8')
const swap = (a, b) => { if (!s.includes(a)) throw new Error(`not there: ${a}`); s = s.replaceAll(a, b) }
swap("  const arrived = new Set<string>()\n", "  const arrived = new Set<string>()\n  let bytes = 0\n  const says = async (what: string) => { await page.waitForTimeout(1500); console.log(`SENT ${process.env.TRY_NAME} ${what} ${bytes} ${[...arrived].join('+') || 'none'}`); await page.screenshot({ path: `${process.env.TRY_PICS}/${process.env.TRY_NAME}-${what}.png` }) }\n")
swap("      const frame = String(payload)\n", "      const frame = String(payload)\n      bytes += frame.length\n")
let n = 0
s = s.replaceAll(/  expect\(\[\.\.\.arrived\]\)\.toEqual\([^\n]*\)\n/g, () => `  await says('${['chat', 'group', 'row', 'live', 'live-row'][n++]}')\n`)
if (n !== 3 && n !== 5) throw new Error(`${n} places`)
writeFileSync('e2e/zz-look.spec.ts', s)
