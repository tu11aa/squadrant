import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// claude plugin test plugin: the captain module's pane-thread hooks against the engine's own test host (#1196).
// Unit logic is in test/plugin-hooks (vitest); these check the hooks as the engine runs them.
const ENV = { SQUADRANT_ROLE: 'captain', SQUADRANT_PANE_KEY: 'captain:p', HOME: '/h' }
const HELLO = { session: 'S', threads: [{ threadId: 't1', agentId: 'a1', topic: 'Pick a cache' }] }
const PANE = {
  plugin: 'squadrant',
  component: 'Pane',
  requestId: 'thread-t1',
  props: { title: 'Thread: Pick a cache', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

/** Hooks for a captain session whose daemon lists one open pane thread, its fork a1 alive. Every ask the pane does not answer is allowed. */
function captain(on: On) {
  mock.env(on, ENV)
  const clock = mock.clock(on)
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.version', () => ({ value: { version: '2.1.340' } }))
  on('agent.list', () => ({ value: [{ id: 'a1' }] as never }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', ($, e) => {
    const path = e.url.replace('http://squadrant', '')
    if (path === '/v1/hello') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(HELLO) } }
    return { value: { status: 503, ok: false, headers: {}, text: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: 'ran' }))
  on('classic.PermissionRequest', () => ({ decision: { behavior: 'allow' } }))
  return clock
}
const start = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

// register.ts hooks tool.check, tool.judge and tool.call with this matcher, so the engine never hears a
// main-conversation call with them. The same literal on the test's own hook shows what it selects.
test('the { agentId: /./ } matcher hears a subagent call and never a main-conversation one', async ($, on) => {
  const heard: string[] = []
  // Registered first: the test's hooks run in order, and captain()'s tool.call answers without next.
  on('tool.call', { agentId: /./ }, (_, e, next) => (heard.push(String(e.agentId)), next(e)))
  on('tool.check', { agentId: /./ }, (_, e, next) => (heard.push('check ' + String(e.agentId)), next(e)))
  on('tool.check', () => ({ decision: 'allow' }))
  const clock = captain(on)
  await start($)
  await clock.settle()
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'other' })
  expect(heard.sort()).toEqual(['check other', 'other'])
})

test('control: an ask from an agent that is no pane thread is answered as usual', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'ask' }))
  await start($)
  await clock.settle()
  const ran = await $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'other' })
  expect((ran as any).isError).not.toBe(true)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test('an ask from a pane thread fork is drawn in its pane; Deny refuses the call (' + surface + ')', async ($, on) => {
    const clock = captain(on)
    on('tool.check', () => ({ decision: 'ask' }))
    await start($)
    await clock.settle()
    const call = $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /git push/ }))?.text).toContain('git push')
    expect((await ui.find({ key: 'hide' }))?.text).toBe('Hide pane')
    await ui.press({ key: 'ask-deny' })
    expect((await call as any).isError).toBe(true)
    await ui.unmount()
  })

  test('Allow once runs the call (' + surface + ')', async ($, on) => {
    const clock = captain(on)
    on('tool.check', () => ({ decision: 'ask' }))
    await start($)
    await clock.settle()
    const call = $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
    await clock.settle()
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'ask-once' })
    expect((await call as any).isError).not.toBe(true)
    await ui.unmount()
  })
}

test('a broken permission hook denies a pane thread fork call (fail closed)', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'ask' }))
  // The engine's mode read fails inside the module's tool.check hook.
  on('state.get', () => ({ deny: 'broken' }))
  await start($)
  await clock.settle()
  const ran = await $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
  expect((ran as any).isError).toBe(true)
})

test('Claude Code\'s deny for a pane thread call stands', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'deny', reason: 'managed' }))
  await start($)
  await clock.settle()
  const ran = await $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
  expect((ran as any).isError).toBe(true)
})
