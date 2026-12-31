// The lines typed in a crew's tab, kept until the daemon confirms them (t121). A restart of the daemon ends the
// connection at any moment: what was not confirmed is sent again to the next one.
import type { AttachInbound } from "@squadrant/core";

export type TypedLine = Extract<AttachInbound, { op: "say" | "answer" }>;

export class TabOutbox {
  private kept: (TypedLine & { n: number })[] = [];
  private last = 0;
  private link?: { write: (line: TypedLine) => void; receipts: boolean };

  /** False: there is no connection, the line waits for the next one. */
  add(line: TypedLine): boolean {
    this.kept.push({ ...line, n: ++this.last });
    if (!this.link) return false;
    this.flush(this.last);
    return true;
  }

  /**
   * The daemon answered the attach. One without receipts (older) never confirms, so what it got counts as sent.
   * Until `disconnected()` only the first call counts: the daemon says it again when codex resumed the thread.
   */
  connected(write: (line: TypedLine) => void, receipts: boolean): void {
    if (this.link) return;
    this.link = { write, receipts };
    this.flush();
  }

  disconnected(): void { this.link = undefined; }

  /** The daemon took or refused line `n`; returns it, once. */
  confirmed(n: number): TypedLine | undefined {
    const line = this.kept.find((l) => l.n === n);
    this.kept = this.kept.filter((l) => l !== line);
    return line;
  }

  /** What no daemon confirmed. */
  unsent(): readonly TypedLine[] { return this.kept; }

  private flush(from = 0): void {
    const { write, receipts } = this.link!;
    for (const line of this.kept) if (line.n >= from) write(line);
    if (!receipts) this.kept = [];
  }
}

/** What the operator typed, whichever way it was sent. */
export function typedText(line: TypedLine): string {
  return line.op === "say" ? line.text : (line.payload as { text: string }).text;
}
