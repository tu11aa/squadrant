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

/**
 * Hooks for a captain session whose daemon lists one open pane thread, its fork a1 alive. An open with wait (an ask's
 * pane) resolves when a close carries its value, as the engine's does. `requests`: what the daemon's poll hands out.
 */
function captain(on: On, requests: object[] = [], toolCalls: Array<{ tool: string }> = []) {
  mock.env(on, ENV)
  const clock = mock.clock(on)
  const waits = new Map<string, (value: unknown) => void>()
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.version', () => ({ value: { version: '2.1.340' } }))
  on('agent.list', () => ({ value: [{ id: 'a1' }] as never }))
  const opens: Array<{ id: string; wait?: true }> = []
  const closes: Array<{ id: string; value?: unknown }> = []
  on('ui.open', (_, e) => {
    opens.push(e)
    return e.wait ? new Promise(r => waits.set(e.id, value => r({ value: { isPlaced: true, value } }))) : { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    closes.push(e)
    waits.get(e.id)?.(e.value)
    waits.delete(e.id)
    return { value: undefined }
  })
  /** The person closes a pane by hand: a waiting open resolves with no value. */
  const closeByHand = (id: string) => {
    waits.get(id)?.(undefined)
    waits.delete(id)
  }
  on('http.fetch', ($, e) => {
    const path = e.url.replace('http://squadrant', '')
    const ok = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (path === '/v1/hello') return ok(HELLO)
    if (path.startsWith('/v1/next') && requests.length > 0) return ok(requests.shift())
    if (path.startsWith('/v1/ack')) return ok({ ok: true })
    if (path.startsWith('/v1/result')) return ok({})
    return { value: { status: 503, ok: false, headers: {}, text: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => (toolCalls.push(e), { result: 'ran' }))
  on('classic.PermissionRequest', () => ({ decision: { behavior: 'allow' } }))
  return { settle: () => clock.settle(), opens, closes, closeByHand }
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

// The card waits on an ask pane opened with the asking hook's own $ (wait: true): the engine counts that wait as the
// person's time, so the hook's own clock stops and the operator may take as long as they need. Awaiting a promise of
// the module's own was cut at the hook budget (10 s in production, 40 s in this no-JIT test build).
// The 45 s proof cannot run here: the kit's own hooks stand for the engine and have the same 40 s budget, and may
// make no $ call, so none of them can hold a wait that long. It is owed to the live proof.
test('a pane ask holds on an ask pane of its own (wait: true); the card\'s press closes it with the answer', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'ask' }))
  await start($)
  await clock.settle()
  const call = $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
  await clock.settle()
  const ask = clock.opens.find(o => o.wait === true)
  expect(ask?.id).toMatch(/^ask-/)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'ask-once' })
  expect((await call as any).isError).not.toBe(true)
  expect(clock.closes.find(c => c.id === ask!.id)?.value).toBe('once')
  await ui.unmount()
})

test('closing the ask pane by hand denies the call', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'ask' }))
  await start($)
  await clock.settle()
  const call = $.tool.call({ tool: 'Bash', command: 'git push', agentId: 'a1' })
  await clock.settle()
  clock.closeByHand(clock.opens.find(o => o.wait === true)!.id)
  expect((await call as any).isError).toBe(true)
})

test('the thread button states what it grants; a push gets only the exact command', async ($, on) => {
  const clock = captain(on)
  on('tool.check', () => ({ decision: 'ask' }))
  await start($)
  await clock.settle()
  const call = $.tool.call({ tool: 'Bash', command: 'git push --force origin main', agentId: 'a1' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ key: 'ask-thread' }))?.text).toBe('Allow this exact command for the rest of this thread')
  await ui.press({ key: 'ask-deny' })
  expect((await call as any).isError).toBe(true)
  await ui.unmount()
})

test('a closed thread stops its fork with TaskStop; the fork\'s later calls are denied', async ($, on) => {
  const toolCalls: Array<{ tool: string; task_id?: string }> = []
  const clock = captain(on, [{ id: 'r1', verb: 'thread.close', args: { threadId: 't1' } }], toolCalls)
  await start($)
  await clock.settle()
  expect(toolCalls.filter(c => c.tool === 'TaskStop').map(c => c.task_id)).toEqual(['a1'])
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' })
  expect((ran as any).deny).toBe('squadrant: this pane thread was parked or closed')
  expect(toolCalls.filter(c => c.tool === 'Bash')).toEqual([])
})
