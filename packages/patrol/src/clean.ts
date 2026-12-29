// What must not leave this machine: checked before a ticket is made and before a healer's work is pushed. It knows
// shapes and names, not every private fact; the healer is asked to leave out the rest.

export interface CleanNames {
  /** The name of this person's home folder. */
  user: string;
  /** The other registered projects and their groups. */
  names: string[];
}
/** `sample`: enough to find it, not enough to use it. */
export interface Private { what: string; sample: string }

const TOKENS: [string, RegExp][] = [
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g],
  ["an API key", /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{20,}/g],
  ["a Telegram token", /\b\d{8,10}:[A-Za-z0-9_-]{35}/g],
  ["a Slack token", /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g],
  ["an AWS key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["a private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g],
  ["a token", /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
];
/** Names that stand for anybody. */
const ANYBODY = new Set(["x", "me", "you", "user", "username", "name", "someone", "somebody", "test", "foo", "bar", "alice", "bob", "runner", "shared", "dev"]);
const HOME = /(?:\/Users\/|\/home\/)([A-Za-z][\w.-]*)/g;
const MAIL = /\b[\w.+-]+@((?:[\w-]+\.)+[A-Za-z]{2,})\b/g;
const PUBLIC_MAIL = /^(?:.*\.)?(?:example\.(?:com|org|net)|github\.com|noreply\.github\.com|.*\.(?:invalid|test|localhost))$/i;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function privateIn(text: string, o: CleanNames): Private[] {
  const out: Private[] = [];
  const add = (what: string, sample: string) => { if (!out.some((p) => p.what === what && p.sample === sample)) out.push({ what, sample }); };
  for (const [what, re] of TOKENS) for (const m of text.matchAll(re)) add(what, `${m[0].slice(0, 6)}…`);
  for (const m of text.matchAll(HOME)) if (m[1] === o.user || !ANYBODY.has(m[1].toLowerCase())) add("a home folder", m[0]);
  // Claude Code writes a path as a folder name: -Users-ada-me-x.
  if (o.user && new RegExp(`-(?:Users|home)-${escape(o.user)}(?![\\w])`).test(text)) add("a home folder", `-Users-${o.user}`);
  for (const m of text.matchAll(MAIL)) if (!PUBLIC_MAIL.test(m[1])) add("a mail address", `…@${m[1]}`);
  for (const n of o.names) if (n.trim().length > 1 && new RegExp(`(?<![A-Za-z0-9])${escape(n.trim())}(?![A-Za-z0-9])`, "i").test(text)) add("the name of another project", n);
  return out;
}

export const privateSays = (p: Private[]): string => p.map((x) => `${x.what} (${x.sample})`).join(", ");
