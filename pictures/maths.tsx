import { writeAppearance } from '../src/lib/appearance-prefs'
import { AppearanceRows } from '../src/pages/Configuration/tabs/AppearanceRows'
import { asks, Chat, offer, reply, Rows, says } from './base'

const TEXT = 'The roots of $ax^2 + bx + c = 0$ are\n\n$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$\n\nIt costs $5 and $10, and `$HOME` stays.'
const on = (math: boolean) => writeAppearance({ math } as never)
offer({
  off: () => (on(false), <Chat messages={[says('When is $ax^2 + bx + c = 0$?'), reply(TEXT)]} />),
  on: () => (on(true), <Chat messages={[says('When is $ax^2 + bx + c = 0$?'), reply(TEXT)]} />),
  // What tries to draw outside its place, right beside an approval.
  outside: () => (on(true), <Chat messages={[reply('Above $\\raisebox{-9em}{\\Huge\\color{red}FAKE}$ it, $\\kern-30em \\Huge\\color{red}FAKE$.\n\n$$\\\\[-20em] \\Huge\\color{red}FAKE$$'), asks(), reply('$$\\raisebox{20em}{\\Huge\\color{red}FAKE}$$')]} />),
  tall: () => (on(true), <Chat messages={[reply('$$\\Huge\\begin{matrix}a\\\\[20em]b\\\\[20em]c\\\\[20em]d\\end{matrix}$$'), asks()]} />),
  settings: () => <Rows><AppearanceRows /></Rows>,
})
