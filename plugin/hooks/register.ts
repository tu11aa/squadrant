import type { EngineInterface, Register } from 'claude-code'
import { makeCompactHandler, makeSubmitHandler, runControlLoop } from './control-loop.ts'
import { buildHello, socketPathFrom } from './identity.ts'
import { createStateReporter } from './state-reporter.ts'
import { createToolSignals, type ToolSignals } from './tool-signals.ts'
import { createThreadController, type AskPane, type ThreadController } from './thread-controller.ts'
import { askPane, threadBand, threadPane } from './thread-pane.tsx'

// Squadrant's Claude module: pulls requests from the daemon's control socket and runs them.
// It acts only on requests it pulled from there, never on session.receive.
// Every hook is guarded: a failure here must never reach the session. The one exception is fail-closed: a pane
// thread fork's tool.check / tool.call hook that fails denies the call.
let generation = 0
let busy = false
let turns = 0
// The live reporter of the current module run; session.state feeds it.
let reporter: ReturnType<typeof createStateReporter> | undefined
// The captain run's pane threads (#1196); undefined in any other role.
let threads: ThreadController | undefined

// Tells the daemon of this session's tool calls (t104); undefined where nobody asked for them.
let tools: ToolSignals | undefined
/** How long a Read waits for the project rules of its file. */
const RULES_WAIT_MS = 1_000

interface Fault { what: string; error?: { name: string; message: string; stack?: string } }
// Posts a fault to the daemon of the current module run, which gives it to Patrol. Unset: nobody is there to hear it.
let postFault: ((f: Fault) => Promise<void>) | undefined
const told = new Map<string, number>()
/** Something here failed. Three times at most for one kind, as a tick or a render comes again and again. */
const reportFault = (what: string, e?: unknown) => {
  const n = (told.get(what) ?? 0) + 1
  told.set(what, n)
  if (n > 3) return
  const error = e instanceof Error ? { name: e.name, message: e.message.slice(0, 300), stack: e.stack?.slice(0, 2000) } : e === undefined ? undefined : { name: 'Error', message: String(e).slice(0, 300) }
  // harmless: the daemon is not reached, so there is nobody to tell
  void postFault?.({ what, ...(error ? { error } : {}) }).catch(() => {})
}

/** A tool hook of ours failed: from now on the hook processes tell of this session's calls. */
const toolsFailed = (err: unknown) => {
  reportFault('the hook that reports a tool call failed', err)
  tools?.broken()
  tools = undefined
}

const RETIRED = 'squadrant: this pane thread was parked or closed'
/** A fork this run's pane threads hold, or held before a park, close or loss. */
const owned = (agentId: string | undefined) => threads?.byAgent(agentId) !== undefined || threads?.isRetired(agentId) === true

/** An ask pane opened with the asking hook's own $: its wait stops that hook's clock. */
const askPaneOf = ($: EngineInterface): AskPane => async a => {
  const r = await $.ui.open({ id: a.paneId, title: a.title, wait: true })
  return r.isPlaced ? { isPlaced: true, value: r.value } : { isPlaced: false, reason: r.reason }
}

/** The tool's arguments from a tool.call event, without the envelope. */
const argsOf = (e: object): Record<string, unknown> => {
  const { tool: _t, tool_use_id: _u, agentId: _a, requestMeta: _m, ...args } = e as Record<string, unknown>
  return args
}

export const register: Register = on => {
  // A hot reload re-runs register: retire any loop from the previous run.
  generation++

  on('session.state', async ($, e, next) => {
    busy = e.status === 'busy'
    try {
      reporter?.session(e.status, e.waitingFor)
      threads?.sessionState(e.status, e.waitingFor)
    } catch (err) {
      reportFault('the state of the session was not taken', err)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) turns++
    else {
      // Not awaited: a park posts to the daemon, and the fork's turn end must not wait on it.
      try {
        void threads?.turnComplete(e.agentId, e.answer, e.reason).catch(err => reportFault('the end of a thread turn was not taken', err))
      } catch (err) {
        reportFault('the end of a thread turn was not taken', err)
      }
    }
    return next(e)
  })

  // A pane thread's permission asks are answered in its pane. Claude Code's allow and deny, and the classifier's, stand.
  // Matched on agentId (a RegExp never matches an absent key): main-conversation calls are not heard. A tool.call
  // hook that may match a call turns off a web fetch's or search's backgrounding, a served call's live output and
  // Code Mode's wait for it. Keep this literal: validate and plugin/tests read it as written.
  // The ask's card waits on a pane of its own opened with this hook's $ (wait: true): that stops the hook's clock, so
  // the operator has as long as they need. Awaiting a promise of our own would be cut at the hook's 10 s budget.
  on('tool.check', { agentId: /./ }, async ($, e, next) => {
    const c = threads
    if (c?.isRetired(e.agentId)) return { decision: 'deny', reason: RETIRED }
    if (!c?.byAgent(e.agentId)) return next(e)
    const verdict = await next(e)
    if (verdict.decision !== 'ask') return verdict
    // In auto mode the classifier decides first, as for the main chat; tool.judge below draws what it leaves.
    const isAuto = (await $.state.get({ plugin: 'engine', key: 'mode' })).value === 'auto'
    return c.check({ agentId: e.agentId!, tool: e.tool, input: e.input, signal: next.signal, askPane: askPaneOf($) }, verdict, isAuto)
  }).catch(($, e, next) => {
    reportFault('the permission hook of the pane threads failed')
    return owned(e.agentId) ? { decision: 'deny', reason: 'squadrant: the thread pane permission hook failed' } : next(e)
  })

  on('tool.judge', { agentId: /./ }, async ($, e, next) => {
    const c = threads
    if (c?.isRetired(e.agentId)) return { decision: 'deny', reason: RETIRED }
    if (!c?.byAgent(e.agentId)) return next(e)
    return c.judged({ agentId: e.agentId!, tool: e.tool, input: e.input, signal: next.signal, askPane: askPaneOf($) }, await next(e))
  }).catch(($, e, next) => {
    reportFault('the permission hook of the pane threads failed')
    return owned(e.agentId) ? { decision: 'deny', reason: 'squadrant: the thread pane permission hook failed' } : next(e)
  })

  // Observes a pane thread's calls: activity in its pane, and the actions its park lists. A retired fork's call never runs.
  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    const c = threads
    if (c?.isRetired(e.agentId)) return { deny: RETIRED }
    if (!c?.byAgent(e.agentId)) return next(e)
    const args = argsOf(e)
    c.callStarted(e.agentId!, e.tool, args)
    let ran
    try {
      ran = await next(e)
    } catch (err) {
      c.callEnded(e.agentId!, e.tool, args, { isError: true })
      throw err
    }
    c.callEnded(e.agentId!, e.tool, args, { deny: ran.deny, isError: ran.isError })
    return ran
  }).catch(($, e, next) => {
    // After the call ran, its own error comes this way too: that one is the tool's.
    if (!next.called) reportFault('the tool hook of the pane threads failed')
    return owned(e.agentId) && !next.called ? { deny: 'squadrant: the thread pane tool hook failed' } : next(e)
  })

  // The session's tool calls, as signs of life for the daemon (t104). They only look: Claude's verdict and the tool's
  // result go on as they are. The checks that may refuse a call are a hook process, which runs also without this module.
  // Two rules keep the refusals of the pane threads above whole. Registered after them, so that theirs is the last word.
  // And no .catch here: when a hook beneath fails, the engine asks this one's .catch too, and its next(e) would drop the
  // refusal of the other. What can fail here is caught inside.
  on('tool.check', async ($, e, next) => {
    try {
      if (e.tool_use_id !== undefined) tools?.start(e.tool, e.agentId)
    } catch (err) {
      toolsFailed(err)
    }
    return next(e)
  })

  // Built-in tools only, by name: see the note on tool.call above. Mirrors MODULE_TOOLS in packages/shared/src/lib/tool-signals.ts.
  // @ts-ignore: the engine's list of names lacks Grep and Glob, which a session can have
  on('tool.call', { tool: ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const ran = await next(e)
    try {
      // A refused or interrupted call has no end, as with the hooks.
      if (!tools || ran.deny !== undefined || next.signal.aborted) return ran
      const path = (e as { file_path?: unknown }).file_path
      const file = e.tool === 'Read' && !ran.isError && typeof path === 'string' ? path : undefined
      const rules = tools.end(e.tool, { agentId: e.agentId, failed: ran.isError === true, file })
      if (!file) return ran
      const LATE = Symbol('late')
      const got = await Promise.race([rules, $.clock.sleep(RULES_WAIT_MS).then((): typeof LATE => LATE)])
      const context = [...(tools?.kept() ?? []), ...(typeof got === 'string' ? [got] : [])]
      if (got === LATE) tools?.keep(rules)
      return context.length ? { ...ran, context: [...(ran.context ?? []), ...context] } : ran
    } catch (err) {
      toolsFailed(err)
      return ran
    }
  })

  // A pane thread's report stays in its pane; so does a parked or closed one's last report.
  on('agent.report', async ($, e, next) => {
    try {
      if (owned(e.agentId)) return { consumed: 'squadrant: a pane thread answers in its pane' }
    } catch (err) {
      reportFault('the report of a thread was not taken', err)
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    try {
      const c = threads
      const t = c?.byPane(e.requestId)
      if (c && t) return threadPane($, $.ui.resolve(e), c, t, { rows: e.props.scroll.bodyRows, columns: e.props.bodyColumns })
      const a = c?.askByPane(e.requestId)
      if (c && a) return askPane($.ui.resolve(e), c, a.thread, a.ask, e.props.bodyColumns)
    } catch (err) {
      reportFault('a pane could not be drawn', err)
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    try {
      const c = threads
      if (c && c.threads().length > 0) return threadBand($, $.ui.resolve(e), c)
    } catch (err) {
      reportFault('the band of the threads could not be drawn', err)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // /clear keeps the process alive and fires no new session.start: keep polling.
    if (e.reason !== 'clear') {
      generation++
      // The ended run's reporter must not post its old state with its old handle.
      reporter = undefined
      threads = undefined
      tools = undefined
      postFault = undefined
    }
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      const mine = ++generation
      const stopped = () => generation !== mine
      // $.env.get needs literal names, so each variable is spelled out.
      const [taskId, crewProject, role, paneKey, side, sideProject, sideName, threadId, threadProject, stateDir, config, xdg, home, sessionKind] = await Promise.all([
        $.env.get('SQUADRANT_CREW_TASK_ID'),
        $.env.get('SQUADRANT_CREW_PROJECT'),
        $.env.get('SQUADRANT_ROLE'),
        $.env.get('SQUADRANT_PANE_KEY'),
        $.env.get('SQUADRANT_SIDE_SESSION'),
        $.env.get('SQUADRANT_SIDE_PROJECT'),
        $.env.get('SQUADRANT_SIDE_NAME'),
        $.env.get('SQUADRANT_THREAD_ID'),
        $.env.get('SQUADRANT_THREAD_PROJECT'),
        $.env.get('SQUADRANT_STATE_DIR'),
        $.env.get('SQUADRANT_CONFIG'),
        $.env.get('XDG_STATE_HOME'),
        $.env.get('HOME'),
        $.env.get('CLAUDE_CODE_SESSION_KIND'),
      ])
      const vals: Record<string, string | undefined> = {
        SQUADRANT_CREW_TASK_ID: taskId ?? undefined,
        SQUADRANT_CREW_PROJECT: crewProject ?? undefined,
        SQUADRANT_ROLE: role ?? undefined,
        SQUADRANT_PANE_KEY: paneKey ?? undefined,
        SQUADRANT_SIDE_SESSION: side ?? undefined,
        SQUADRANT_SIDE_PROJECT: sideProject ?? undefined,
        SQUADRANT_SIDE_NAME: sideName ?? undefined,
        SQUADRANT_THREAD_ID: threadId ?? undefined,
        SQUADRANT_THREAD_PROJECT: threadProject ?? undefined,
        SQUADRANT_STATE_DIR: stateDir ?? undefined,
        SQUADRANT_CONFIG: config ?? undefined,
        XDG_STATE_HOME: xdg ?? undefined,
        HOME: home ?? undefined,
        CLAUDE_CODE_SESSION_KIND: sessionKind ?? undefined,
      }
      const env = (k: string) => vals[k]
      const hello = buildHello(env, {
        sessionId: await $.session.id(),
        claudeVersion: (await $.session.version()).version,
      })
      if (!hello) return started
      const socketPath = socketPathFrom(env)
      const request = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
          const r = await $.http.fetch('http://squadrant' + path, {
            method,
            body: body === undefined ? undefined : JSON.stringify(body),
            headers: { 'content-type': 'application/json' },
            socketPath,
            timeoutMs: 35_000,
          })
          let json: any
          try {
            json = r.text ? JSON.parse(r.text) : undefined
          } catch {
            // harmless: the caller sees no answer and says so
            json = undefined
          }
          return { status: r.status, json }
        }
      let handle: string | undefined
      const post = async (path: string, body: object) => {
        await request('POST', path, body)
      }
      told.clear()
      postFault = async f => {
        if (handle && !stopped()) await post('/v1/event?session=' + encodeURIComponent(handle), { kind: 'fault', ...f })
      }
      const posting = createStateReporter({
        // Only a 200 counts: a 404 (daemon restarted) is sent again after the re-hello.
        post: async body => {
          if (!handle || stopped()) return false
          return (await request('POST', '/v1/event?session=' + encodeURIComponent(handle), body)).status === 200
        },
      })
      reporter = posting
      const postEvent = async (body: object) => {
        if (!handle || stopped()) throw new Error('not connected to the daemon')
        const r = await request('POST', '/v1/event?session=' + encodeURIComponent(handle), body)
        if (r.status !== 200 || typeof r.json?.ok !== 'boolean') throw new Error('the daemon answered ' + r.status)
        return r.json as { ok: boolean; reason?: string }
      }
      const rulesOn = (await $.env.get('SQUADRANT_RULES_INJECT')) !== '0'
      tools = createToolSignals(async s => {
        if (!handle || stopped()) return undefined
        // Asked for each time: /clear gives the session a new id.
        const now = s.phase === 'broken' ? s : { ...s, sessionId: await $.session.id(), ...(s.file && rulesOn ? { cwd: await $.session.cwd() } : { file: undefined }) }
        const r = await request('POST', '/v1/tool?session=' + encodeURIComponent(handle), now)
        return r.status === 200 ? r.json : undefined
      })
      const panes =
        hello.role === 'captain'
          ? createThreadController({
              spawn: async a => {
                const r = await $.agent.spawn({ subagentType: 'fork', prompt: a.prompt, description: ('thread: ' + a.topic).slice(0, 60) })
                if (r.deny !== undefined) return { deny: r.deny }
                return r.agentId ? { agentId: r.agentId } : { deny: 'no local agent was started' }
              },
              openPane: async a => (await $.ui.open({ id: a.paneId, title: a.title, ...(a.focus ? { focus: true } : {}) })).isPlaced,
              closePane: async id => {
                await $.ui.close({ id })
              },
              closeAskPane: async (id, value) => {
                await $.ui.close({ id, value })
              },
              // A background agent is a task: TaskStop takes its agent id.
              stopAgent: async agentId => {
                await $.tool.call({ tool: 'TaskStop', task_id: agentId })
              },
              sleep: ms => new Promise<void>(r => $.clock.after(ms, () => r())),
              log: line => $.ui.log(line, { to: 'debug' }),
              failed: reportFault,
              project: hello.project,
              send: (agentId, text) => $.session.send({ to: { agentId }, text }),
              postEvent,
              redraw: () => $.ui.invalidate('ui.render'),
            })
          : undefined
      threads = panes
      // The box text is not an event: poll it, and stop with this run.
      const tick = $.clock.every(1000, async () => {
        if (stopped()) {
          tick.cancel()
          return
        }
        try {
          posting.input((await $.prompt.read()).text)
        } catch (err) {
          reportFault('the input box could not be read', err)
        }
      })
      void runControlLoop({
        hello,
        request,
        onHello: (session, reply) => {
          handle = session
          posting.rehello()
          if (panes && reply.threads?.length) void panes.reattach(reply.threads).catch(err => reportFault('the threads were not attached again', err))
        },
        handlers: {
          ...panes?.handlers,
          submit: makeSubmitHandler({
            submit: a => $.prompt.submit({ text: a.text }),
            sleep: ms => {
              let timer: { cancel(): void } | undefined
              const done = new Promise<void>(r => {
                timer = $.clock.after(ms, () => r())
              })
              return Object.assign(done, { cancel: () => timer?.cancel() })
            },
            postDropped: (id, reason) => {
              // harmless: with the daemon gone there is no other way to it
              if (handle) void post('/v1/event?session=' + encodeURIComponent(handle), { kind: 'submit.dropped', id, reason }).catch(() => {})
            },
          }),
          compact: makeCompactHandler({
            compact: args => $.session.compact(args) as Promise<{ skip?: string; tokensBefore?: number; tokensAfter?: number }>,
            isBusy: () => busy,
            turnsCompleted: () => turns,
            sleep: ms => new Promise<void>(r => $.clock.after(ms, () => r())),
            now: () => Date.now(),
          }),
        },
        sleep: ms => new Promise<void>(r => $.clock.after(ms, () => r())),
        log: () => {},
        failed: reportFault,
        stopped,
      }).catch(err => reportFault('the module stopped listening', err))
    } catch (err) {
      // Before the first hello nobody hears it: the daemon then types, as without this module.
      reportFault('the module did not start', err)
    }
    return started
  })
}
