# src/control/daemon/

Driver-agnostic daemon core. Contains all logic that does not depend on
concrete agent drivers (CodexInteractiveDriver, DaemonCmux, headless-launcher,
etc.). Those live in the host (`squadrantd.ts`).

## Owns

| File | Responsibility |
|------|----------------|
| `start.ts` | `startDaemon(ctx, opts, pkgVersion)` — wires all factories, runs boot recovery, starts timers, returns `DaemonHandle` |
| `context.ts` | `DaemonContext` shared state bag + `buildContext(opts)` + `SquadrantdOpts` type |
| `attach.ts` | `createAttach(ctx)` — broadcast fan-out + gate-promotion timers |
| `tab-input.ts` | `createTabInput(ctx)` — lines typed in a crew's tab: receipts, and the end of the tabs at a stop |
| `probes.ts` | `createProbes(ctx)` — daemon-direct surface-liveness probes |
| `delivery.ts` | `createDelivery(ctx, ...)` — mailbox append + daemon-direct captain delivery loop (#332) |
| `gates.ts` | `createGateResolver(ctx)` — routes captain approve/deny to the owning driver |
| `server.ts` | `createServer(ctx, handlers)` — IPC socket server + message router |
| `snapshot-gather.ts` | Pure I/O helpers for the dashboard snapshot (log stats, store stats, results) |

## Public Interface

```typescript
import { startDaemon } from "./daemon/start.js";
// ctx must have: attach handlers, codexDriver, opencodeBridge,
// cmuxEventsBridge, daemonCmux, daemonDirectCmux already set.
const handle = startDaemon(ctx, opts, pkgVersion);
```

## Depends On

- `../daemon.ts` (`createDaemon`) — state machine
- `../protocol.ts` — IPC framing
- `../mailbox.ts` — mailbox I/O
- `health.ts` in `@squadrant/patrol` — health assembly
- `../snapshot.ts` — dashboard snapshot assembly
- `@squadrant/shared` — types, config, constants

## Doesn't Belong Here

Concrete driver classes (`CodexInteractiveDriver`, `OpencodeSseBridge`,
`CmuxEventsBridge`, `DaemonCmux`), `headless-launcher`, and `runtimes/index`
all live in the host (`squadrantd.ts`). Importing them here would break the
driver-agnostic boundary verified by the Task-9 grep gate.
