/** Single-quote `s` for a POSIX shell: nothing inside is expanded. */
export function posixQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
