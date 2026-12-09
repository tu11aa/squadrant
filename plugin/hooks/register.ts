import type { Register } from 'claude-code'
import { makeCompactHandler, makeSubmitHandler, runControlLoop } from './control-loop.ts'
import { buildHello, socketPathFrom } from './identity.ts'
import { createStateReporter } from './state-reporter.ts'

// Squadrant's Claude module: pulls requests from the daemon's control socket and runs them.
// It acts only on requests it pulled from there, never on session.receive.
// Every hook is guarded: a failure here must never reach the session.
let generation = 0
let busy = false
let turns = 0
// The live reporter of the current module run; session.state feeds it.
let reporter: ReturnType<typeof createStateReporter> | undefined

export const register: Register = on => {
  // A hot reload re-runs register: retire any loop from the previous run.
  generation++

  on('session.state', async ($, e, next) => {
    busy = e.status === 'busy'
    try {
      reporter?.session(e.status, e.waitingFor)
    } catch {
      // never throw out of a hook
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) turns++
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // /clear keeps the process alive and fires no new session.start: keep polling.
    if (e.reason !== 'clear') {
      generation++
      // The ended run's reporter must not post its old state with its old handle.
      reporter = undefined
    }
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      const mine = ++generation
      const stopped = () => generation !== mine
      // $.env.get needs literal names, so each variable is spelled out.
      const [taskId, crewProject, role, paneKey, side, sideProject, sideName, threadId, threadProject, stateDir, config, xdg, home] = await Promise.all([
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
            json = undefined
          }
          return { status: r.status, json }
        }
      let handle: string | undefined
      const post = async (path: string, body: object) => {
        await request('POST', path, body)
      }
      const posting = createStateReporter({
        // Only a 200 counts: a 404 (daemon restarted) is sent again after the re-hello.
        post: async body => {
          if (!handle || stopped()) return false
          return (await request('POST', '/v1/event?session=' + encodeURIComponent(handle), body)).status === 200
        },
      })
      reporter = posting
      // The box text is not an event: poll it, and stop with this run.
      const tick = $.clock.every(1000, async () => {
        if (stopped()) {
          tick.cancel()
          return
        }
        try {
          posting.input((await $.prompt.read()).text)
        } catch {
          // never throw out of a hook
        }
      })
      void runControlLoop({
        hello,
        request,
        onHello: session => {
          handle = session
          posting.rehello()
        },
        handlers: {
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
        stopped,
      }).catch(() => {})
    } catch {
      // never throw out of a hook
    }
    return started
  })
}
