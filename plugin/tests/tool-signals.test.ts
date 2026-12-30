import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// claude plugin test plugin: the module's tool signals (t104) as the engine runs them. Logic: test/plugin-hooks.
const CREW = { SQUADRANT_CREW_TASK_ID: 't1', SQUADRANT_CREW_PROJECT: 'p', HOME: '/h' }

/** A session whose daemon answers POST /v1/tool with `answer`; what it was sent is in `sent`. */
function session(on: On, answer: (body: any) => object | undefined, env: Record<string, string> = CREW, hello: object = { session: 'S' }) {
  mock.env(on, env)
  const clock = mock.clock(on)
  const sent: any[] = []
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.version', () => ({ value: { version: '2.1.358' } }))
  on('agent.list', () => ({ value: [{ id: 'a1' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('http.fetch', (_, e) => {
    const path = e.url.replace('http://squadrant', '')
    const reply = (status: number, body?: unknown) => ({ value: { status, ok: status === 200, headers: {}, text: body ? JSON.stringify(body) : '' } })
    if (path === '/v1/hello') return reply(200, hello)
    if (!path.startsWith('/v1/tool')) return reply(503)
    const body = JSON.parse(String((e as any).init?.body ?? (e as any).body))
    sent.push(body)
    const a = answer(body)
    return a ? reply(200, a) : reply(500)
  })
  return { sent, settle: () => clock.settle() }
}
const start = ($: any) => $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })

// What the rules add to the result is in test/plugin-hooks: the engine gives no context to a plugin's own $.tool.call.
test('the end of a Read is told with its file and folder', async ($, on) => {
  const s = session(on, b => ({ ok: true, ...(b.file ? { context: 'RULE for ' + b.file } : {}) }))
  on('tool.call', () => ({ result: 'text' }))
  on('tool.check', () => ({ decision: 'allow' }))
  await start($)
  await s.settle()
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
  await s.settle()
  expect(ran.result).toBe('text')
  expect(s.sent[s.sent.length - 1]).toEqual({ phase: 'end', tool: 'Read', file: '/w/a.ts', sessionId: 'sess-1', cwd: '/w' })
})

test('a daemon that fails changes nothing about the call', async ($, on) => {
  const s = session(on, () => undefined)
  on('tool.call', () => ({ result: 'text' }))
  await start($)
  await s.settle()
  const ran: any = await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
  expect(ran.result).toBe('text')
})

test('a web search is not heard at its end: a hook there turns off its running in the background', async ($, on) => {
  const s = session(on, () => ({ ok: true }))
  on('tool.call', () => ({ result: 'text' }))
  await start($)
  await s.settle()
  await $.tool.call({ tool: 'WebSearch', query: 'x' })
  await s.settle()
  expect(s.sent.map(b => b.phase)).toEqual(['start'])
})

// The engine asks the .catch of the hook around a failed one too, so an observer with a .catch drops the refusal.
test('the refusal of a failed pane thread hook stays, whichever tool it is', async ($, on) => {
  const env = { SQUADRANT_ROLE: 'captain', SQUADRANT_PANE_KEY: 'captain:p', HOME: '/h' }
  const s = session(on, () => ({ ok: true }), env, { session: 'S', threads: [{ threadId: 't1', agentId: 'a1', topic: 'T' }] })
  const ranTools: string[] = []
  on('tool.check', () => ({ decision: 'ask' }))
  on('state.get', () => ({ deny: 'broken' }))
  on('tool.call', (_, e) => (ranTools.push(e.tool), { result: 'ran' }))
  await start($)
  await s.settle()
  for (const call of [{ tool: 'Bash', command: 'git push' }, { tool: 'Write', file_path: '/w/a', content: 'x' }, { tool: 'WebSearch', query: 'x' }]) {
    const ran: any = await $.tool.call({ ...call, agentId: 'a1' } as never)
    expect(ran.isError).toBe(true)
  }
  expect(ranTools).toEqual([])
})
