import { applyOwnCss, writeOwnCss } from '../src/lib/own-css/own-css'
import { OwnCssRow } from '../src/pages/Configuration/tabs/OwnCssRow'
import { asks, Chat, offer, reply, Rows, says } from './base'

const CSS = `[data-own-css="reply"] {
  font-family: Georgia, "DejaVu Serif", serif;
}
[data-own-css="reply"] h2 {
  color: var(--color-accent);
}
[data-own-css="message"] {
  border: 1px solid var(--color-accent);
  border-radius: 4px;
}`
const chat = () => (
  <Chat messages={[says('Clean up the scratch folder, please.'), reply('## The plan\n\nI delete `/tmp/scratch` **for good** and keep [the notes](https://acme.example).\n\n- 14 files, all older than a month\n- nothing outside the folder'), asks()]} />
)
const use = (css: string) => applyOwnCss({ on: css !== '', css })
offer({
  before: () => (use(''), chat()),
  after: () => (use(CSS), chat()),
  settings: () => {
    writeOwnCss({ on: true, css: `${CSS}\n[data-own-css="reply"] p {\n  display: none;\n  font-size: 1.1em;\n}` })
    return <Rows><OwnCssRow /></Rows>
  },
})
