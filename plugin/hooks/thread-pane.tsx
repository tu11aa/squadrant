/** @jsxRuntime classic */
/** @jsx h */
/** @jsxFrag Fragment */
// Draws pane threads (#1196): a thread's pane and the band above the prompt. Rendering only: state and behaviour live
// in thread-controller.ts. Button handlers use the render hook's `$`, so an open they ask for counts as the person's.
import type { EngineInterface, Elements, RenderSurface } from 'claude-code'
import { fitLog, threadTitle, type ThreadController } from './thread-controller.ts'
import type { ThreadView } from './threads.ts'

type Els = Elements[RenderSurface]

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** One thread's pane. `rows` and `columns` are the pane body's (e.props.scroll.bodyRows, e.props.bodyColumns). */
export function threadPane($: EngineInterface, els: Els, c: ThreadController, t: ThreadView, size: { rows: number; columns: number }) {
  const { Box, Text, Input, Button, Markdown } = els
  const ask = t.asks[0]
  const isWorking = t.status === 'starting' || t.status === 'thinking'
  // Header, input, buttons, and the rows the activity line, ask card and permission note take.
  const reserved = 4 + (t.activity || isWorking ? 1 : 0) + (ask ? 6 + (ask.reason ? 1 : 0) : 0) + (c.hiddenAsk(t.id) ? 1 : 0)
  const { shown, hidden } = fitLog(t.log, Math.max(3, size.rows - reserved), size.columns)
  // Keys count from the start of the whole log, so a turn keeps its key as older ones scroll away.
  const first = t.log.length - shown.length
  return (
    <Box flexDirection="column">
      <Text dimColor>
        {clip(t.topic, Math.max(10, size.columns - 20))} · {t.status}
        {hidden > 0 ? ' · ' + hidden + ' earlier' : ''}
      </Text>
      {shown.map((turn, i) =>
        turn.who === 'fork' ? (
          <Markdown key={'turn-' + (first + i)} text={turn.text} />
        ) : (
          // A Text takes no key: its keyed Box carries it.
          <Box key={'turn-' + (first + i)}>
            <Text color={turn.who === 'you' ? 'cyan' : undefined} dimColor={turn.who === 'note'}>
              {turn.who === 'you' ? '› ' : '· '}
              {turn.text}
            </Text>
          </Box>
        ),
      )}
      {t.activity ? <Text color="yellow">running: {t.activity}</Text> : isWorking ? <Text dimColor>thinking…</Text> : null}
      {ask && (
        <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text bold>The thread asks to run {ask.tool}</Text>
          <Text>{ask.summary}</Text>
          {ask.reason ? <Text dimColor>{ask.reason}</Text> : null}
          <Box>
            <Button key="ask-once" label="Allow once" onPress={() => c.answer(t.id, ask.id, 'once')} />
            <Button key="ask-thread" label="Allow for the rest of this thread" onPress={() => c.answer(t.id, ask.id, 'thread')} />
            <Button key="ask-deny" label="Deny" onPress={() => c.answer(t.id, ask.id, 'deny')} />
            <Button key="ask-note" label="Deny with a note" onPress={() => c.answer(t.id, ask.id, 'note')} />
          </Box>
          <Text dimColor>For a note, type it in the box below first.</Text>
        </Box>
      )}
      {c.hiddenAsk(t.id) ? <Text color="yellow">A permission prompt may be waiting in Claude Code's own dialog.</Text> : null}
      <Input
        key="say"
        value={c.draft(t.id)}
        placeholder="Reply to the thread · /park to decide"
        submitLabel="send"
        autoFocus
        onInput={value => c.setDraft(t.id, value)}
        onSubmit={value => void c.submit(t.id, value)}
      />
      <Box>
        <Button key="park" label="Park decision" onPress={() => c.parkFromPane(t.id)} />
        <Button key="hide" label="Hide pane" onPress={() => $.ui.close({ id: t.paneId }).catch(() => {})} />
      </Box>
    </Box>
  )
}

/** The band row: open threads, each a button that reopens its pane, and the ones waiting on the operator. */
export function threadBand($: EngineInterface, els: Els, c: ThreadController) {
  const { Box, Text, Button } = els
  const open = c.threads()
  return (
    <Box flexDirection="column">
      <Box>
        <Text color="magenta">Threads: </Text>
        {open.map(t => (
          <Button key={'show-' + t.id} plain onPress={() => $.ui.open({ id: t.paneId, title: threadTitle(t.topic), focus: true }).catch(() => {})}>
            {clip(t.topic, 30)} <Text dimColor>{t.status}</Text>
          </Button>
        ))}
      </Box>
      {open
        .filter(t => t.asks.length > 0)
        .map(t => (
          <Box key={'ask-' + t.id}>
            <Text color="yellow">thread {clip(t.topic, 40)} waits for your OK</Text>
          </Box>
        ))}
      {open
        .filter(t => t.asks.length === 0 && c.hiddenAsk(t.id))
        .map(t => (
          <Box key={'prompt-' + t.id}>
            <Text color="yellow">thread {clip(t.topic, 40)} may be waiting on Claude Code's permission dialog</Text>
          </Box>
        ))}
    </Box>
  )
}
