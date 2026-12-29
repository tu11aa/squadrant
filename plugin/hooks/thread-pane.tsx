/** @jsxRuntime classic */
/** @jsx h */
/** @jsxFrag Fragment */
// Draws pane threads (#1196): a thread's pane and the band above the prompt. Rendering only: state and behaviour live
// in thread-controller.ts. Button handlers use the render hook's `$`, so an open they ask for counts as the person's.
import type { EngineInterface, Elements, RenderSurface } from 'claude-code'
import { fitLog, textRows, threadTitle, type ThreadController } from './thread-controller.ts'
import { askCard, type Ask, type ThreadView } from './threads.ts'

type Els = Elements[RenderSurface]

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Rows an ask card takes: border, title, the whole text wrapped, its notes, the buttons and the hint. */
const cardRows = (ask: Ask, columns: number) => 7 + textRows(ask.summary, columns - 2) + (ask.reason ? 1 : 0) + (ask.more > 0 ? 1 : 0)

/**
 * An ask card: what will run (never clipped silently), and its buttons. The thread button states what it grants and is
 * left out where the card could not show the whole call or the tool takes no grant. A press closes the ask's pane with
 * the answer, which ends the hook waiting on it.
 */
function card(els: Els, c: ThreadController, t: ThreadView, ask: Ask) {
  const { Box, Text, Button } = els
  const { note, threadLabel } = askCard(ask)
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text bold>The thread asks to run {ask.tool}</Text>
      <Text>{ask.summary}</Text>
      {note ? <Text color="yellow">{note}</Text> : null}
      {ask.reason ? <Text dimColor>{ask.reason}</Text> : null}
      <Box flexWrap="wrap">
        <Button key="ask-once" label="Allow once" onPress={() => c.answer(t.id, ask.id, 'once')} />
        {threadLabel ? <Button key="ask-thread" label={threadLabel} onPress={() => c.answer(t.id, ask.id, 'thread')} /> : null}
        <Button key="ask-deny" label="Deny" onPress={() => c.answer(t.id, ask.id, 'deny')} />
        <Button key="ask-note" label="Deny with a note" onPress={() => c.answer(t.id, ask.id, 'note')} />
      </Box>
      <Text dimColor>For a note, type it in the thread pane's box first.</Text>
    </Box>
  )
}

/** The pane one ask waits on (its id is the ask's): the same card as in the thread's pane. */
export function askPane(els: Els, c: ThreadController, t: ThreadView, ask: Ask, columns: number) {
  const { Box, Text } = els
  return (
    <Box flexDirection="column">
      <Text dimColor>{clip(t.topic, Math.max(10, columns - 20))}</Text>
      {card(els, c, t, ask)}
    </Box>
  )
}

/** One thread's pane. `rows` and `columns` are the pane body's (e.props.scroll.bodyRows, e.props.bodyColumns). */
export function threadPane($: EngineInterface, els: Els, c: ThreadController, t: ThreadView, size: { rows: number; columns: number }) {
  const { Box, Text, Input, Button, Markdown } = els
  const ask = t.asks[0]
  const isWorking = t.status === 'starting' || t.status === 'thinking'
  // Header, input, buttons, and the rows the activity line, ask card and permission note take.
  const reserved = 4 + (t.activity || isWorking ? 1 : 0) + (ask ? cardRows(ask, size.columns) : 0) + (c.hiddenAsk(t.id) ? 1 : 0)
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
      {ask ? card(els, c, t, ask) : null}
      {c.hiddenAsk(t.id) ? <Text color="yellow">A permission prompt may be waiting in Claude Code's own dialog.</Text> : null}
      <Input
        key={ask ? 'say-ask' : 'say'}
        value={c.draft(t.id)}
        placeholder="Reply to the thread · /park to decide"
        submitLabel="send"
        autoFocus
        onInput={value => c.setDraft(t.id, value)}
        onSubmit={value => void c.submit(t.id, value).catch(() => { /* harmless: the pane shows what was not sent */ })}
      />
      <Box>
        <Button key="park" label="Park decision" onPress={() => c.parkFromPane(t.id)} />
        <Button key="hide" label="Hide pane" onPress={() => $.ui.close({ id: t.paneId }).catch(() => { /* harmless: the pane is closed already */ })} />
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
          <Button key={'show-' + t.id} plain onPress={() => $.ui.open({ id: t.paneId, title: threadTitle(t.topic), focus: true }).catch(() => { /* harmless: the operator sees no pane and presses again */ })}>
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