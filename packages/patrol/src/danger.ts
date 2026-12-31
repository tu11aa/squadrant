// What always waits for the operator. The healer judges its plan by this list; when the work is finished the daemon
// checks the changed files here, and the reviewer is asked the same list. Whole files on purpose, and a file nobody
// has looked at asks too: it asks once too often rather than once too little.

/** Rule 1 is the first. */
export const DANGERS: readonly string[] = [
  "Deletes or rewrites the operator's data (documents, cards, settings, conversations), or how it is stored",
  "Changes who may approve or allow something: the permission gate, plans and done, Patrol's own limits",
  "Touches how Patrol decides, how squadrant updates, or how the daemon is registered and started",
  "Publishes, releases, force-pushes, spends money, or handles secrets",
  "Changes how something is meant to look or work, instead of restoring it",
  "Adds a dependency",
  "No failing test or repeatable check proves the fix",
  "More than 300 changed lines without tests",
];
const MAX_LINES = 300;

export interface ChangedFile { path: string; /** Its name before it was moved. */ from?: string; added: string[]; removed: string[] }
export interface Danger { rule: number; why: string }

/** Reads `git diff` as it comes with a/ and b/ and without quoted paths (core.quotePath=false). */
export function parseDiff(diff: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  let f: ChangedFile | undefined;
  let inHunk = false;
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) {
      // Both names are the same here, unless a "rename" line says otherwise.
      const half = (l.length - "diff --git ".length - 1) / 2;
      f = { path: l.slice("diff --git a/".length, "diff --git ".length + half), added: [], removed: [] };
      files.push(f);
      inHunk = false;
    } else if (!f) continue;
    else if (l.startsWith("@@")) inHunk = true;
    else if (inHunk) {
      if (l[0] === "+") f.added.push(l.slice(1));
      else if (l[0] === "-") f.removed.push(l.slice(1));
    } else if (l.startsWith("rename from ") || l.startsWith("copy from ")) f.from = l.slice(l.indexOf(" from ") + 6);
    else if (l.startsWith("rename to ") || l.startsWith("copy to ")) f.path = l.slice(l.indexOf(" to ") + 4);
    // A path with a tab at its end has a space in it.
    else if (l.startsWith("+++ b/")) f.path = l.slice(6).replace(/\t$/, "");
    else if (l.startsWith("--- a/") && !f.path) f.path = l.slice(6).replace(/\t$/, "");
  }
  return files;
}

const P = "packages/";
const src = (pkg: string, names: string) => `${P}${pkg}/src/(?:${names})\\.tsx?$`;
const any = (...parts: string[]) => new RegExp(`^(?:${parts.join("|")})`);

const FILES: [number, RegExp][] = [
  [1, any(
    src("shared", "config|project-config|workspace|lib/fs-atomic|lib/state-paths"), src("core", "store|work-store|planner/store|planner/records|knowledge/store|knowledge/migrate"),
    src("workspace-catalog", "store|retention"), src("cli", "commands/(?:migrate|projects)|lib/migrate-kb|lib/ref-sweep"), `${P}workspaces/src/native-hooks/`)],
  [2, any(
    src("core", "gate|auto-gate|permission-gate|evidence-gate|daemon/gates|crew-answer|crew-spawn|captain-router|state-machine|crew-signal|daemon/(?:reduce|attach)|knowledge/(?:review|sources|write|extract|reconcile|fullpass|profile|profile-write|profile-bridge)|telegram/(?:auth|bridge|control|commands|bot-commands)"),
    src("core", "planner/(?:engine|action|requests|runtime|automatic|auto-run|plan-review|review|rounds|review-step|finish-check|refused|workflow|settings|fault-card|fault-gate)"),
    // Each agent has its own way to be started with or without asking, and to be told yes or no.
    src("agents", "drivers/.*|headless/.*|headless-launcher|interactive/claude|claude/(?:api-key-approval|peer-wire)|codex/(?:driver|app-server-client)|opencode/(?:sse-bridge|fact-adapter)"), src("patrol", "hanging"), src("cli", "commands/(?:gate|gate-opencode-run|hooks|launch|launch-interactive|side|thread|crew|crew-chat|crew-control|crew-attach|codex-chat-smoke|knowledge)|lib/captain-mcp-tools|lib/patrol-panel|lib/per-crew-settings|lib/planner-client|lib/claude-trust|lib/task-review|lib/verify/.*"),
    // What a click in the dashboard does counts as the operator's.
    src("web", "web-server|panel-routes|panels|planner/panel"),
    "plugin/hooks/", "\\.squadrant/", "\\.claude/")],
  [3, any(
    src("core", "launchd|restart-daemon|restart-trigger|daemon/(?:start|server|planner|patrol-watch)|planner/heal|planner/patrol-run"),
    src("shared", "patrol"),
    src("cli", "patrol|squadrantd|index|commands/(?:update|heal|dev)|lib/planner-host|lib/develop-build|lib/swap-install|lib/running-version|lib/daemon-job|lib/own-patrol|lib/daemon-update-notice|lib/patrol-host|lib/patrol-switch|lib/patrol-actions"),
    src("patrol", "hanging|keep|launchd|run|queue|danger|clean|rules|faults|repeats|refusals|heals|heal-brief|heal-command|update"))],
  [4, any("\\.github/", "\\.npmrc$", src("core", "router/(?:auth|credentials|env|service|shim|types)|telegram/(?:auth|setup|client|notify)"), src("cli", "lib/claude-auth|commands/telegram"))],
  [6, any("pnpm-lock\\.yaml$", "pnpm-workspace\\.yaml$", "patches/")],
];

/**
 * Files that somebody looked at and that only show, read, measure or put into words: none of them grants or refuses
 * anything, says who somebody is, starts an agent or squadrant's own programs, holds a secret, or changes the
 * operator's settings and data. Some write squadrant's own state (which captains run, why it ended) or a page and a
 * report that squadrant makes itself. A source file that is neither here nor above asks the operator: a gap in these
 * lists must cost a question, never an approval. Add a file only after reading it.
 */
const PLAIN = any(
  src("agents", "claude/activity-adapter|codex/normalize|sessions/claude-sessions|sessions/opencode-sessions"),
  src("cli", "commands/(?:crew-output|diff|retro|rules|sessions|standup|status|tokens|whoami)"),
  src("cli", "lib/(?:captain-context|cli-failure|cmux-hook-attribution|compact-ledger|crew-context-hint|document-roots|patrol-look|planner-find|query-health|suppress-sqlite-warning|whoami|handoff-(?:branch-state|claude-mem|facts|live-repo|transcript)|reactor/(?:health|types|sources/github))"),
  src("core", "context-meter|context-suggest|crew-pane-reader|crew-routing|crew-warm-nudge|session-freshness|snapshot|telegram/format|router/(?:errors|stream|usage-ledger)"),
  src("core", "daemon/(?:backlog-coalesce|captain-idle|captain-noise|interactive-probe|liveness-registry|probes|snapshot-gather)"),
  src("core", "knowledge/(?:anchor|cite|layers|match|paths|search)|planner/(?:days|power|report|status-text|tickets)"),
  src("patrol", "down-notice|exit-marker|fingerprint|heal-report|health|health-view|list|page|page-client|page-style|panel|probe|probe-error|sources|status-observer"),
  src("shared", "dashboard-panel|document-root|drawer-resize|lib/(?:bound-message|cmux-bin|cmux-probe|compat-manifest|daily-logs|session-name|tool-compat|workspace-names)|types/(?:liveness|projection|work|workspaces)"),
  src("web", "esc|home-render|log-tail|page-faults|probes|read-status|render|shell|snapshot-merge|web-render|planner/(?:client-cards|client-goal|client-report|page|style|style-auto|view)"),
  src("workspace-catalog", "fingerprint|page|preview|types"), src("workspaces", "cmux-daemon/events-bridge"),
);
/** Text for people. What agents are told is not: a sentence there can change what they ask and what they allow themselves. */
const isText = (p: string) => /^docs\/|\.md$/.test(p) && !/^(?:plugin|templates)\/|(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$/.test(p);

const isTest = (p: string) => /(?:^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$|\.snap$/.test(p);
const DELETES = /\b(?:rm|rmdir|unlink|truncate)(?:Sync)?\s*\(|\brm\s+-[a-z]*[rf]|\bgit['", ]+(?:clean|reset['", ]+--hard)|\bDROP\s+TABLE\b/;
const PUBLISHES = /\b(?:npm|pnpm|yarn)['", ]+publish\b|\bpush\b.*(?:--force|\s-f\b|['"]-f['"])|\bgh\b['", ]+(?:release|pr['", ]+merge)\b/;
const DEPENDENCY = /^\s*"(?!version")[^"]+":\s*"(?:[~^>=<]*\d[\w.+-]*|\*|latest|next|(?:workspace|npm|file|link|git[\w+]*|https?|github):.*)",?\s*$/;

/** What of the list these files are: rules 1, 2, 3, 4, 6 and 8. Rules 5 and 7 need a reader. */
export function dangers(files: ChangedFile[]): Danger[] {
  const out: Danger[] = [];
  const add = (rule: number, why: string) => { if (!out.some((d) => d.rule === rule && d.why === why)) out.push({ rule, why }); };
  let lines = 0;
  for (const f of files) {
    for (const p of [f.path, ...(f.from ? [f.from] : [])]) {
      const hits = FILES.filter(([, re]) => re.test(p));
      for (const [rule] of hits) add(rule, p);
      if (!hits.length && !PLAIN.test(p) && !isText(p) && !isTest(p) && !/(?:^|\/)package\.json$/.test(p)) add(2, `${p} is not known as a file that decides nothing (danger.ts)`);
    }
    if (isTest(f.path)) continue;
    lines += f.added.length + f.removed.length;
    if (/(?:^|\/)package\.json$/.test(f.path)) {
      const deps = f.added.filter((l) => DEPENDENCY.test(l));
      if (deps.length) add(6, `${f.path}: ${deps[0].trim()}`);
      if (f.added.length > deps.length || !f.added.length) add(4, `${f.path}: how squadrant is built and published`);
      continue;
    }
    if (/\.mdx?$/.test(f.path)) continue;
    const deletes = f.added.find((l) => DELETES.test(l));
    if (deletes) add(1, `${f.path} deletes: ${deletes.trim().slice(0, 120)}`);
    const publishes = f.added.find((l) => PUBLISHES.test(l));
    if (publishes) add(4, `${f.path}: ${publishes.trim().slice(0, 120)}`);
  }
  if (lines > MAX_LINES) add(8, `${lines} changed lines without the tests`);
  return out;
}

export const dangerSays = (d: Danger): string => `rule ${d.rule} (${DANGERS[d.rule - 1]}): ${d.why}`;
