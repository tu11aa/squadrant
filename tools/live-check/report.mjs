// What a take leaves behind: metrics, data.json, review.html, log.md and the digest.
import fs from "node:fs";
import path from "node:path";

export const TEMPLATE_MARK = /<meta name="live-check-template" content="(\d+)">/;
const DATA_OPEN = '<script type="application/json" id="data">';

export const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);

export function emptyData(title, variants, areas) {
  return { report: { title, tool: "squadrant tools/live-check" }, variants, areas, takes: [], checks: [], findings: [], deferred: [], not_covered: [] };
}

/** Folds one take's results into the page's data: a failure opens a finding, a later pass marks it fixed. */
export function addTake(data, take, results) {
  data.takes.push({ id: take.id, name: take.name, at: take.at, sha: take.sha, ...(take.page ? { page: take.page } : {}), metrics: null });
  for (const r of results) {
    let check = data.checks.find((c) => c.id === r.id);
    if (!check) data.checks.push((check = { id: r.id, area: r.area, kind: r.kind, findings: [], title: r.title, runs: [] }));
    let finding = data.findings.find((f) => check.findings.includes(f.id) && !f.fixed);
    let status = r.status;
    if (status === "fail" && !finding) {
      finding = { id: `F${data.findings.length + 1}`, title: `${r.title}: ${r.fail?.found ?? r.text}`, found: { take: take.id, text: r.text } };
      if (r.shot) finding.found.shot = `${r.shot}-${Object.keys(r.status_by_variant ?? {})[0] ?? data.variants[0]}.png`;
      data.findings.push(finding);
      check.findings.push(finding.id);
    } else if (status === "pass" && finding) {
      status = "fixed";
      finding.fixed = { take: take.id, sha: take.page ?? take.sha, text: r.text };
      // The after picture at the same width and theme as the before one. A general check has no picture of its own:
      // it takes this take's picture of the step the fault was seen in.
      const [, step, variant] = finding.found.shot?.match(/^(.*)-t\d+-(\d+-\w+)\.png$/) ?? [];
      const shot = r.shot ?? results.find((x) => x.shot === `${step}-${take.id}`)?.shot;
      if (shot) finding.fixed.shot = `${shot}-${variant ?? data.variants[0]}.png`;
    }
    const run = { take: take.id, status, text: r.text };
    for (const k of ["shot", "more", "show", "eyes", "status_by_variant", "fail", "debug", "pair", "planted"]) if (r[k]) run[k] = r[k];
    check.runs.push(run);
  }
}

const takeOf = (shot) => Number(/-t(\d+)-\d+-\w+\.png$/.exec(shot)?.[1] ?? 0);
/**
 * The page holds its pictures and its log: the board and the Documents tab show it without the folder beside it, up to
 * 64 MB. The newest take goes in first. Gives how many pictures were left out: the page reads those from shots/.
 */
export function writePage(dir, template, data, room = 60_000_000) {
  writeLog(dir, data);
  const shots = path.join(dir, "shots");
  const pictures = {};
  let left = 0;
  for (const f of (fs.existsSync(shots) ? fs.readdirSync(shots) : []).filter((f) => f.endsWith(".png")).sort((a, b) => takeOf(b) - takeOf(a))) {
    const uri = `data:image/png;base64,${fs.readFileSync(path.join(shots, f)).toString("base64")}`;
    if (uri.length > room) left++;
    else { pictures[f] = uri; room -= uri.length; }
  }
  const files = [{ name: "log.md", text: fs.readFileSync(path.join(dir, "log.md"), "utf8") }];
  const html = fs.readFileSync(template, "utf8");
  const from = html.indexOf(DATA_OPEN);
  const to = html.indexOf("</script>", from);
  if (from < 0 || to < 0) throw new Error(`no data block in ${template}`);
  const json = JSON.stringify({ ...data, files, pictures }).replace(/</g, "\\u003c");
  fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify(data, null, 1));
  fs.writeFileSync(path.join(dir, "review.html"), html.slice(0, from + DATA_OPEN.length) + "\n" + json + "\n" + html.slice(to));
  return left;
}

function writeLog(dir, data) {
  const out = [`# Live check: ${data.report.title}`, ""];
  for (const take of [...data.takes].reverse()) {
    const runs = data.checks.map((c) => ({ c, r: c.runs.find((r) => r.take === take.id) })).filter((x) => x.r);
    const m = take.metrics ?? {};
    out.push(`## ${take.name}: ${take.page ? `page ${take.page}, tool ${take.sha}` : take.sha} at ${take.at}`, "");
    out.push(`pass ${m.results?.pass ?? "?"}, fail ${m.results?.fail ?? "?"}, fixed ${m.results?.fixed ?? "?"}, unsure ${m.results?.unsure ?? "?"}; planted ${m.planted ?? "?"}, caught ${m.planted_caught ?? "?"}`, "");
    out.push("| Status | Check | Kind | Result |", "|---|---|---|---|");
    for (const { c, r } of runs) out.push(`| ${r.status.toUpperCase()} | ${c.id} | ${c.kind} | ${r.text.replace(/\|/g, "/").replace(/\n/g, " ")} |`);
    for (const { c, r } of runs.filter((x) => x.r.fail)) {
      out.push("", `### FAIL ${c.id}`, `- expected: ${r.fail.expected}`, `- found: ${r.fail.found}`, `- where: ${r.fail.where}`, `- repeat: ${r.fail.repeat}`);
    }
    const later = data.deferred.filter((d) => d.take === take.id);
    if (later.length) out.push("", "Deferred:", ...later.map((d) => `- ${d.text}`));
    out.push("");
  }
  out.push("## Not covered", "", ...data.not_covered.map((t) => `- ${t}`), "");
  fs.writeFileSync(path.join(dir, "log.md"), out.join("\n"));
}

export function folderBytes(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? folderBytes(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size;
  return n;
}

/** The runs file: one line per take; a line is replaced when the same run and take is written again. */
export function saveRun(runsFile, metrics) {
  const lines = fs.existsSync(runsFile) ? fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const at = lines.findIndex((l) => l.run === metrics.run && l.take === metrics.take);
  if (at < 0) lines.push(metrics); else lines[at] = metrics;
  fs.writeFileSync(runsFile, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

export function stats(runsFile, last = 10) {
  const runs = fs.existsSync(runsFile) ? fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(-last) : [];
  if (!runs.length) return "no runs yet";
  const sum = (f) => runs.reduce((a, r) => a + (f(r) ?? 0), 0);
  const known = (k) => runs.filter((r) => r[k] !== null && r[k] !== undefined);
  const out = ["run/take              sha       pass fail  secs  slowest phase   printed  planted  confirmed/reported"];
  for (const r of runs) {
    const secs = Object.values(r.phase_secs).reduce((a, b) => a + (b ?? 0), 0);
    const slow = Object.entries(r.phase_secs).sort((a, b) => b[1] - a[1])[0];
    out.push(`${`${r.run}/${r.take}`.slice(-21).padEnd(21)} ${r.sha.padEnd(9)} ${String(r.results.pass).padStart(4)} ${String(r.results.fail).padStart(4)} ${String(Math.round(secs)).padStart(5)}  ${`${slow[0]} ${Math.round(slow[1])}s`.padEnd(15)} ${String(r.printed_chars).padStart(7)}  ${`${r.planted_caught}/${r.planted}`.padStart(7)}  ${r.defects_confirmed ?? "?"}/${r.findings_reported}`);
  }
  out.push(`tool failures: ${sum((r) => r.tool_failures)}; false FAILs: ${known("false_fails").length ? sum((r) => r.false_fails) : "not noted"}`);
  const signal = sum((r) => r.results.fail) || sum((r) => r.defects_confirmed) || sum((r) => r.planted_caught);
  if (!signal) out.push("no signal: everything passed, nothing confirmed, no planted fault caught");
  return out.join("\n");
}
