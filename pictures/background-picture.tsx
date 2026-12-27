import { repaintTheme } from '../src/hooks/use-theme'
import { startAppearance, writeAppearance } from '../src/lib/appearance-prefs'
import { startChatPicture } from '../src/lib/chat-picture/chat-picture'
import { keepPicture, readPicture } from '../src/lib/chat-picture/picture-file'
import { AppearanceRows } from '../src/pages/Configuration/tabs/AppearanceRows'
import { ChatPictureRow } from '../src/pages/Configuration/tabs/ChatPictureRow'
import { NewChat } from './new-chat-view'
import { asks, Chat, offer, reply, Rows, says } from './base'

startAppearance(repaintTheme)
startChatPicture()
/** Hills at dusk, painted here: nobody's photo. */
async function hills(sky: string[], ground: string[]) {
  const canvas = document.createElement('canvas')
  canvas.width = 1600
  canvas.height = 1100
  const c = canvas.getContext('2d') as CanvasRenderingContext2D
  const fill = c.createLinearGradient(0, 0, 0, 900)
  sky.forEach((color, at) => fill.addColorStop(at / (sky.length - 1), color))
  c.fillStyle = fill
  c.fillRect(0, 0, 1600, 1100)
  ground.forEach((color, at) => {
    c.fillStyle = color
    c.beginPath()
    c.moveTo(0, 1100)
    for (let x = 0; x <= 1600; x += 10) c.lineTo(x, 520 + at * 130 + Math.sin(x / (210 - at * 40) + at * 2) * (70 - at * 12))
    c.lineTo(1600, 1100)
    c.fill()
  })
  const blob = await new Promise<Blob>((done) => canvas.toBlob((made) => done(made as Blob), 'image/png'))
  const picture = await readPicture(new File([blob], 'hills.png', { type: 'image/png' }))
  if (typeof picture === 'string') throw new Error(picture)
  await keepPicture(picture)
  writeAppearance({ chatPicture: picture.id })
  await new Promise((done) => setTimeout(done, 400))
}
const chat = () => (
  <Chat messages={[says('Clean up the scratch folder, please.'), reply('## The plan\n\nI delete `/tmp/scratch` and keep [the notes](https://acme.example).\n\n- 14 files, all older than a month\n- nothing outside the folder'), asks(), reply('I wait for your answer.')]} />
)
offer({
  newchat: async () => (await hills(['#0c1530', '#3b2f5c', '#b0563f'], ['#1f2a3d', '#141c2b', '#0a0f1a']), <NewChat />),
  day: async () => (await hills(['#9cc7ea', '#f3d9b5', '#f7efe2'], ['#7fa38a', '#54806a', '#2f5a4a']), chat()),
  night: async () => (await hills(['#0c1530', '#3b2f5c', '#b0563f'], ['#1f2a3d', '#141c2b', '#0a0f1a']), chat()),
  contrasts: async () => (await hills(['#000000', '#ffffff', '#ff0000'], ['#00ff00', '#0000ff', '#ffff00']), chat()),
  settings: () => <Rows><AppearanceRows /><ChatPictureRow /></Rows>,
})
