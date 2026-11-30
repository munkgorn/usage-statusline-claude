import { expect, mock, test } from 'claude-code/testing'

const SCROLL = { offset: 0, bodyRows: 30 }
const BAND = {
  plugin: 'agent-activity',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 6, bodyColumns: 120, scroll: SCROLL, view: {} },
} as const

test('band shows the limits on desktop only', async ($, on) => {
  mock.clock(on)
  on('turn.start', async (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  on('session.measure', async (_, e) => ({ changed: e.changed }))
  on('ui.render', async ($, e) => {
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  await $.session.measure({
    context: { tokens: 420_000, window: 1_000_000, percent: 86 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 37, resetsAt: '2030-01-01T05:00:00Z' },
      { kind: 'seven_day', percentUsed: 62, resetsAt: '2030-01-04T00:00:00Z' },
    ],
    changed: ['context', 'rateLimits'],
  })
  await $.turn.start({ text: 'hi', turnId: 't0' })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const svg = String((await band.find({ type: 'Svg' }))?.props.source)
  expect(svg).toContain('86%')
  expect(svg).toContain('62%')
  expect(svg).toContain('420k/1M')
  // Near-full context paints the grid red and makes it twinkle while Claude works.
  expect(svg).toContain('#f8595e')
  expect(svg).toContain('class="tw')
  await band.unmount()

  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const other = await $.ui.mount({ ...BAND, surface })
    expect(await other.find({ type: 'Svg' })).toBeUndefined()
    await other.unmount()
  }
})
