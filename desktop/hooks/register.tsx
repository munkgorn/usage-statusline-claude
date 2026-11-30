import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type { LimitWindow, Usage, Workspace } from '../types'
import { CELL_W, LABEL_LEFT, LABEL_RIGHT, bandLabels, blankFor, buildBandSvg } from './svg'

const usage = atom({ plugin: 'agent-activity', key: 'usage' } as const, null)
// Bumped once a minute so the reset countdowns redraw while nothing else moves.
const tick = atom({ plugin: 'agent-activity', key: 'tick' } as const, 0)
// The shape tag declines what an earlier version stored, which outlives a reload.
const workspace = atom({ plugin: 'agent-activity', key: 'workspace' } as const, null, { shape: 'workspace-2' })

type Measured = {
  context: { tokens?: number; window: number; percent?: number }
  rateLimits: LimitWindow[]
}

const toUsage = (m: Measured): Usage => ({
  contextTokens: m.context.tokens,
  contextWindow: m.context.window,
  contextPercent: m.context.percent,
  limits: m.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
})

const git = async ($: EngineInterface, cwd: string, args: string[]) => {
  // The session folder may be an untrusted repo: its core.fsmonitor would run on `git status`.
  const ran = await $.process
    .run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], { timeoutMs: 3000 })
    .catch(() => null)

  return ran !== null && ran.exitCode === 0 ? ran.stdout.trim() : ''
}

const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path

// The session's directory with its git branch, the way the CLI status line reads
// it: a linked worktree's git dir lives under <main>/.git/worktrees/<name>, and
// the common git dir names the main checkout whatever folder the worktree is in.
const readWorkspace = async ($: EngineInterface): Promise<Workspace> => {
  const cwd = await $.session.cwd()
  const home = (await $.env.get('HOME')) ?? ''
  // shortcut: CLAUDE_CODE_REMOTE is a guess at what marks a Claude Code cloud session;
  // swap in the engine's own signal if one turns up.
  const isCloud = (await $.env.get('CLAUDE_CODE_REMOTE')) === 'true'
  const gitDir = await git($, cwd, ['rev-parse', '--absolute-git-dir'])
  const inGit = gitDir !== ''
  const commonDir = inGit ? await git($, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : ''
  const top = inGit ? await git($, cwd, ['rev-parse', '--show-toplevel']) : ''
  const branch = inGit ? (await git($, cwd, ['symbolic-ref', '--short', 'HEAD'])) || (await git($, cwd, ['rev-parse', '--short', 'HEAD'])) : ''
  const mainRoot = commonDir.endsWith('/.git') ? commonDir.slice(0, -'/.git'.length) : top
  const isWorktree = gitDir.includes('/worktrees/') || cwd.includes('/.claude/worktrees/')

  return {
    path: home !== '' && cwd.startsWith(home) ? '~' + cwd.slice(home.length) : cwd,
    absPath: cwd,
    repo: mainRoot === '' ? undefined : baseName(mainRoot),
    isRepoRoot: top !== '' && top === cwd,
    isWorktree,
    place: isCloud ? 'cloud' : isWorktree ? 'worktree' : 'local',
    branch: branch === '' ? undefined : branch,
  }
}

// Copies to the surface's clipboard where it has one, else macOS's.
const copy = async ($: EngineInterface, text: string, surface?: RenderSurface) => {
  const copied = await $.ui.copy({ text, surface }).catch(() => ({ isCopied: false }))
  if (!copied.isCopied) await $.process.run(['pbcopy'], { stdin: text, timeoutMs: 3000 }).catch(() => null)
}

const refreshWorkspace = async ($: EngineInterface) => {
  const ws = await readWorkspace($)
  await update($, workspace, () => ws)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const ran = await next(e)
    const now = await $.session.usage()
    await update($, usage, () => toUsage(now))
    await refreshWorkspace($)
    $.clock.every(60_000, () => void update($, tick, n => n + 1))

    return ran
  })

  on('session.measure', async ($, e, next) => {
    await update($, usage, () => toUsage(e))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) void refreshWorkspace($)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.surface !== 'desktop') return next(e)
    await read($, tick)
    const u = await read($, usage)
    const ws = await read($, workspace)
    const now = await $.clock.now()
    const { Box, Button, Svg, Text } = $.ui.resolve(e)
    const columns = e.props.bodyColumns
    const labels = bandLabels(ws, columns)
    const band = buildBandSvg(u, ws, labels, e.props.isWorking, now, columns * CELL_W)
    const five = u?.limits.find(l => l.kind === 'five_hour')
    const week = u?.limits.find(l => l.kind === 'seven_day')
    const alt = `Context ${u?.contextPercent ?? '--'}%, 5h ${five?.percentUsed ?? '--'}%, week ${week?.percentUsed ?? '--'}%`
    // The SVG draws the labels; these Buttons of blank space over them only take the press
    // (a transparent text color does not hide the text on desktop).

    return (
      <Box position="relative" width={columns}>
        <Svg source={band.source} alt={alt} width={band.width} height={band.height} isInteractive />
        {ws !== null && labels.folder !== undefined && (
          <Box position="absolute" top={0} left={LABEL_LEFT - 2}>
            <Button key="copy-folder" plain onPress={press => copy($, ws.absPath, press.surface)}>
              <Text mono>{blankFor(labels.folder.head + labels.folder.last)}</Text>
            </Button>
          </Box>
        )}
        {ws?.branch !== undefined && labels.branch !== undefined && (
          <Box position="absolute" top={0} right={LABEL_RIGHT}>
            <Button key="copy-branch" plain onPress={press => copy($, ws.branch ?? '', press.surface)}>
              <Text mono>{blankFor(labels.branch)}</Text>
            </Button>
          </Box>
        )}
      </Box>
    )
  })

}
