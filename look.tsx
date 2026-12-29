import { expandImageAttachments } from '../src/lib/attachments/images'
import { saveShrinksPictures } from '../src/lib/picture-size'

/** What a picture of this size is sent as, with shrinking on and off. */
Object.assign(window, {
  send: async (width: number, height: number, shrinks: boolean, noise: boolean) => {
    saveShrinksPictures(shrinks)
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#eef'
    context.fillRect(0, 0, width, height)
    context.fillStyle = '#123'
    context.font = '20px sans-serif'
    for (let y = 40; y < height; y += 40) context.fillText('small text on a big screen '.repeat(12), 20, y)
    if (noise) {
      const pixels = context.getImageData(0, 0, width, height)
      for (let i = 0; i < pixels.data.length; i++) if (i % 4 !== 3) pixels.data[i] = Math.random() * 255
      context.putImageData(pixels, 0, 0)
    }
    const file = new File([await canvas.convertToBlob({ type: 'image/png' })], 'shot.png', { type: 'image/png' })
    const { images, read, failures } = await expandImageAttachments([{ id: 'a', name: file.name, size: file.size, type: file.type, file }])
    const sent = images[0] && (await createImageBitmap(await (await fetch(`data:${images[0].mime};base64,${images[0].data}`)).blob()))
    return { from: +(file.size / 1e6).toFixed(1), mime: images[0]?.mime, width: sent?.width, height: sent?.height, mb: images[0] && +((images[0].data.length * 0.75) / 1e6).toFixed(1), label: read[0]?.label, failures }
  },
})
