import type { Register } from 'claude-code'
import { makeCompactHandler, runControlLoop } from './control-loop.ts'
import { buildHello, socketPathFrom } from './identity.ts'

// Squadrant's Claude module: pulls requests from the daemon's control socket and runs them.
// It acts only on requests it pulled from there, never on session.receive.
// Every hook is guarded: a failure here must never reach the session.
let generation = 0
let busy = false
let turns = 0

export const register: Register = on => {
  // A hot reload re-runs register: retire any loop from the previous run.
  generation++

  on('session.state', async ($, e, next) => {
    busy = e.status === 'busy'
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) turns++
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // /clear keeps the process alive and fires no new session.start: keep polling.
    if (e.reason !== 'clear') generation++
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      const mine = ++generation
      const stopped = () => generation !== mine
      // $.env.get needs literal names, so each variable is spelled out.
      const vals: Record<string, string | undefined> = {
        SQUADRANT_CREW_TASK_ID: (await $.env.get('SQUADRANT_CREW_TASK_ID')) ?? undefined,
        SQUADRANT_CREW_PROJECT: (await $.env.get('SQUADRANT_CREW_PROJECT')) ?? undefined,
        SQUADRANT_ROLE: (await $.env.get('SQUADRANT_ROLE')) ?? undefined,
        SQUADRANT_PANE_KEY: (await $.env.get('SQUADRANT_PANE_KEY')) ?? undefined,
        SQUADRANT_SIDE_SESSION: (await $.env.get('SQUADRANT_SIDE_SESSION')) ?? undefined,
        SQUADRANT_THREAD_ID: (await $.env.get('SQUADRANT_THREAD_ID')) ?? undefined,
        SQUADRANT_STATE_DIR: (await $.env.get('SQUADRANT_STATE_DIR')) ?? undefined,
        SQUADRANT_CONFIG: (await $.env.get('SQUADRANT_CONFIG')) ?? undefined,
        XDG_STATE_HOME: (await $.env.get('XDG_STATE_HOME')) ?? undefined,
        HOME: (await $.env.get('HOME')) ?? undefined,
      }
      const env = (k: string) => vals[k]
      const hello = buildHello(env, {
        sessionId: await $.session.id(),
        claudeVersion: (await $.session.version()).version,
      })
      if (!hello) return started
      const socketPath = socketPathFrom(env)
      void runControlLoop({
        hello,
        request: async (method, path, body) => {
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
        },
        handlers: {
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
