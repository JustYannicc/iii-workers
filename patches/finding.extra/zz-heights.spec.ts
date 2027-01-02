import { test } from '@playwright/test'
import { createRowHeights } from '../../src/components/chat/row-heights'
import { open } from './transcript-page'

const CASES = [
  { name: 'plain', query: 'turns=60&mixed=1', phone: false },
  { name: 'giant', query: 'turns=60&mixed=1&giant=200000', phone: false },
  { name: 'phone', query: 'turns=200&mixed=1', phone: true },
]
for (const { name, query, phone } of CASES)
  test(name, async ({ page }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 })
    const full = () =>
      page.evaluate(
        () => document.querySelector('[data-message-list]')?.scrollHeight ?? 0,
      )
    await page.addInitScript(() => {
      const first: [string, number, string][] = []
      Object.assign(window, { __first: first })
      new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes)
            if (node instanceof HTMLElement)
              for (const row of [
                ...(node.matches('[data-message-row]') ? [node] : []),
                ...node.querySelectorAll<HTMLElement>('[data-message-row]'),
              ])
                if (row.parentElement?.matches('.chat-message-stack'))
                  first.push([
                    row.dataset.messageRow ?? '',
                    row.offsetHeight,
                    document.fonts.status,
                  ])
      }).observe(document, { childList: true, subtree: true })
    })
    await open(page, query)
    const opened = await full()
    const drawn = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '.chat-message-stack > [data-message-row]',
        ),
      ].map((n) => [n.dataset.messageRow, n.getBoundingClientRect().height]),
    )
    console.log(
      `F ${name} ${JSON.stringify(await page.evaluate(() => (window as never as { __first: unknown[] }).__first.slice(0, 40)))}`,
    )
    console.log(`D ${name} ${JSON.stringify(drawn)}`)
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, 'ResizeObserver')
    })
    await page.reload()
    await page.locator('[data-message-row]').first().waitFor()
    await page.waitForTimeout(1500)
    const all = await full()
    const seen = await page.evaluate(() => {
      // biome-ignore lint/suspicious/noExplicitAny: a probe
      const messages = (window as any).__transcript.messages() as any[]
      const by = new Map(messages.map((m) => [m.id, m]))
      const nodes = [
        ...document.querySelectorAll<HTMLElement>('.chat-message-stack > *'),
      ]
      return nodes.map((node, i) => {
        const box = node.getBoundingClientRect()
        const next = nodes[i + 1]?.getBoundingClientRect()
        const key = node.dataset.messageRow ?? ''
        const m = by.get(key)
        const space = node.dataset.spaceAbove
        const prose = node.querySelector('.chat-prose')
        const parts = prose
          ? [...prose.children].slice(0, 14).map((c) => {
              const s = getComputedStyle(c)
              return `${c.tagName}${c.getBoundingClientRect().height.toFixed(1)}(${s.marginTop},${s.marginBottom},lh${s.lineHeight})`
            })
          : []
        return {
          key,
          role: m?.role ?? '',
          content: String(m?.content ?? ''),
          real: (next ? next.top : box.bottom) - box.top,
          box: box.height,
          width: node.offsetWidth,
          space,
          prose: prose?.getBoundingClientRect().height ?? 0,
          parts,
          line: node.querySelector('[data-reply-footer]') !== null,
        }
      })
    })
    const heights = createRowHeights()
    const width = seen.find((s) => s.role === 'assistant')?.width ?? 736
    // biome-ignore lint/suspicious/noExplicitAny: a probe
    const flat = (s: (typeof seen)[number]): any =>
      s.role
        ? {
            kind: 'message',
            key: s.key,
            message: { role: s.role, content: s.content },
          }
        : { kind: 'activity-group', key: s.key }
    // Only its width counts: too far off to teach a factor.
    heights.learn(
      { kind: 'message', key: 'w', message: { role: 'x', content: '' } } as never,
      100_000,
      width,
    )
    const place = new Map(
      seen.map((s, i) => [
        s.key,
        { above: i ? flat(seen[i - 1]) : undefined, midTurn: !s.line },
      ]),
    )
    const sums = new Map<string, { n: number; guess: number; real: number }>()
    for (const s of seen) {
      const long = s.content.length > 50_000 ? '-giant' : ''
      const kind = `${s.role || 'group'}${long}/space=${s.space}`
      const sum = sums.get(kind) ?? { n: 0, guess: 0, real: 0 }
      sum.n++
      sum.guess += heights.guess(flat(s), place.get(s.key))
      sum.real += s.real
      sums.set(kind, sum)
    }
    console.log(
      `H ${name} width ${width} opened ${opened} all ${all} share ${(opened / all).toFixed(4)}`,
    )
    for (const [kind, s] of sums)
      console.log(
        `H ${name} ${kind} n${s.n} guess ${(s.guess / s.n).toFixed(1)} real ${(s.real / s.n).toFixed(1)} ratio ${(s.real / s.guess).toFixed(3)}`,
      )
    console.log(
      `A ${name} ${JSON.stringify(seen.map((s) => [s.key, s.role, s.space ?? '', s.line ? 1 : 0, heights.guess(flat(s), place.get(s.key)), Math.round(s.real * 10) / 10, s.content.length]))}`,
    )
    for (const s of seen.slice(0, 12).concat(seen.slice(-6)))
      console.log(
        `H ${name} row ${s.key} ${s.role} space=${s.space} guess ${heights.guess(flat(s), place.get(s.key))} real ${s.real.toFixed(1)} box ${s.box.toFixed(1)} prose ${s.prose.toFixed(1)} chars ${s.content.length} ${s.parts.join(' ')}`,
      )
  })
