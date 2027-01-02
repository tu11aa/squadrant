// The two Patrol tools of `squadrant mcp`, built like the planner's: one to read, one to do one thing.
import { plannerActor } from "./planner-client.js";
import { faultLine, faultText, patrolAct, patrolList, patrolShow, patrolState, realPatrol, statusLines, type PatrolAction, type PatrolDeps } from "./patrol-actions.js";
import { patrolRunNow } from "./patrol-host.js";

export type PatrolMcpRole = "commander" | "captain" | "task-captain" | "open-captain";

const PROJECT = { type: "string" as const, description: "Project name. Omit for the session's own project." };
type Args = Record<string, unknown>;
/** The session's own project, whatever project a call names. */
type Own = { currentProject(): string | null };
const str = (a: Args, k: string) => (typeof a[k] === "string" && a[k] ? (a[k] as string) : undefined);

export function createPatrolTools(role: PatrolMcpRole, deps?: PatrolDeps) {
  const d = () => deps ?? realPatrol(patrolRunNow);
  const word = role === "commander";
  // The MCP server knows which session it is in: a commander, or a captain. Never the operator, so another project's
  // faults are read by kind and time only.
  const who = (own: Own, said?: string) => {
    const project = own.currentProject();
    return { by: { ...plannerActor("mcp", said), role: word ? "commander" as const : "captain" as const }, ...(project ? { project } : {}) };
  };
  return [
    {
      name: "patrol_status", project: "none" as const,
      description: "Faults of squadrant itself, as Patrol collects them: state, open faults, the build this Mac runs, what is worth a look, a search, or one fault with its evidence. Same as `squadrant patrol status|list|show`.",
      fields: {
        fault: { type: "string" as const, description: "One fault, e.g. f-1a2b3c4d5e." },
        search: { type: "string" as const, description: "Search all days, newest 50." },
        from: { type: "string" as const, description: "YYYY-MM-DD; closed faults from this day (30 days at most)." }, to: { type: "string" as const, description: "YYYY-MM-DD." },
      },
      async run(a: Args, _p: string, own: Own) {
        const w = who(own);
        const id = str(a, "fault");
        if (id) return faultText(patrolShow(id, w, d()));
        const q = { ...(str(a, "search") ? { search: str(a, "search")! } : {}), ...(str(a, "from") ? { from: str(a, "from")! } : {}), ...(str(a, "to") ? { to: str(a, "to")! } : {}) };
        const list = patrolList(q, w, d());
        return [statusLines(patrolState(d(), w)), "", ...(list.length ? list.map(faultLine) : ["No fault to show."])].join("\n");
      },
    },
    {
      name: "patrol_do", project: "default" as const, required: ["action"],
      description: [
        "One Patrol action. {\"type\":\"report\",\"what\":\"…\",\"area\"?} tells of a fault in squadrant itself; {\"type\":\"run\"} looks now; {\"type\":\"ignore\",\"fault\",\"why\"}; {\"type\":\"heal\",\"fault\"} gives it the next healer; {\"type\":\"same\",\"fault\",\"as\":\"#12 or t3\"} joins it to the ticket or card about the same problem.",
        ...(role === "task-captain" ? ["Only the healer of a fault, as its card says: {\"type\":\"cause\",\"fault\",\"is\",\"title\",\"text\",\"commit\"?} and {\"type\":\"tell-commander\",\"text\"}."] : []),
        ...(word ? ["{\"type\":\"on\"}, {\"type\":\"off\",\"confirm\"?} {\"type\":\"set\",\"every\":minutes,\"healers\":n,\"perDay\":n,\"autoFix\":true|false,\"updates\":true|false} (autoFix false: no new healer starts, the limits are kept; updates: a develop build installs the newest develop by itself) and {\"type\":\"back\",\"confirm\"?} (put the build before the last update back) are the operator's decisions: pass their own words as `word`."] : []),
      ].join(" "),
      fields: {
        project: PROJECT, action: { type: "object" as const, description: "The action object." },
        ...(word ? { word: { type: "string" as const, description: "The operator's own words, when the action is theirs." } } : {}),
      },
      async run(a: Args, p: string, own: Own) {
        const action = (typeof a.action === "string" ? JSON.parse(a.action) : a.action) as PatrolAction;
        return (await patrolAct(action, { ...who(own, str(a, "word")), about: p }, d())).message;
      },
    },
  ];
}
