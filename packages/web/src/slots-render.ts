// The "Test slots" box at the top of System > Live: what holds a slot, what waits, and the settings (defaults.heavy).
import { HEAVY_LIMITS, HEAVY_PRIORITIES, heavyDuration, type HeavyEntry, type HeavyPriority, type HeavySettings } from "@squadrant/shared";
import { esc } from "./esc.js";

export interface SlotsView {
  settings: HeavySettings;
  projects: string[];
  running: HeavyEntry[];
  waiting: HeavyEntry[];
}

const LABEL: Record<HeavyPriority, string> = { high: "High", normal: "Normal", low: "Low" };

function row(e: HeavyEntry, now: number, next?: number): string {
  const who = [e.project ?? "no project", e.session].filter(Boolean).join(" · ");
  return `<tr class="slot-row"><td class="w-s"><span class="pill ${next ? "s-stale" : "s-alive"}">${next ? `next ${next}` : "running"}</span></td>`
    + `<td class="w-who" title="${esc(who)}">${esc(who)}</td><td class="w-c" title="${esc(`${e.command}\n${e.cwd}`)}">${esc(e.command)}</td>`
    + `<td class="w-t">${next ? "waits" : "for"} ${heavyDuration(now - e.since)}</td></tr>`;
}

function priority({ settings, projects }: SlotsView): string {
  const level = (p: string) => settings.priority[p] ?? "normal";
  const set = HEAVY_PRIORITIES.filter((l) => l !== "normal").flatMap((l) => projects.filter((p) => level(p) === l));
  const chips = set.map((p) => `<span class="pchip ${level(p)}">${esc(p)} ${LABEL[level(p)]}</span>`).join("");
  const rest = set.length ? `${projects.length - set.length} Normal` : projects.length === 1 ? "1 project" : `all ${projects.length} projects equal`;
  const line = (p: string) => `<div class="prio-row"><span>${esc(p)}</span><span class="lvl" role="group" aria-label="Priority of ${esc(p)}">`
    + HEAVY_PRIORITIES.map((l) => `<button type="button" data-prio="${esc(p)}" data-level="${l}" class="${l === level(p) ? `on ${l}` : ""}" aria-pressed="${l === level(p)}">${LABEL[l]}</button>`).join("")
    + `</span></div>`;
  return `<details class="prio" data-prio-fold><summary><b>Priority</b>${chips}<span class="slots-sum">${rest}</span></summary><div class="prio-list">${projects.map(line).join("")}</div></details>`;
}

export function renderSlots(view: SlotsView | undefined, now: number): string {
  if (!view) return "";
  const { settings: s, running, waiting } = view;
  const on = s.mode === "on";
  const sum = on ? `${running.length} of ${s.slots} slots in use · ${waiting.length} waiting` : "off: heavy commands start at once";
  const none = on ? "No tests or builds are running." : "Tests and builds start without waiting. When you switch it on, sessions that started meanwhile join at their next start.";
  const field = (key: "slots" | "workers", label: string) => `<label>${label} <input type="number" min="1" max="${HEAVY_LIMITS[key]}" value="${s[key]}" data-slots-set="${key}"></label>`;
  return [
    `<div class="slots" data-slots><div class="slots-h"><h2 class="section-title">Test slots</h2><span class="slots-sum">${sum}</span></div>`,
    running.length + waiting.length
      ? `<table class="live-grid"><tbody>${running.map((e) => row(e, now)).join("")}${waiting.map((e, i) => row(e, now, i + 1)).join("")}</tbody></table>`
      : `<p class="slots-note">${none}</p>`,
    `<div class="slots-set"><label>Queue <select data-slots-set="mode"><option value="on"${on ? " selected" : ""}>On</option><option value="off"${on ? "" : " selected"}>Off</option></select></label>`,
    field("slots", "Slots"), field("workers", "Workers per vitest"),
    `<span class="slots-err" data-slots-err role="alert"></span></div>`,
    view.projects.length ? priority(view) : "",
    `</div>`,
  ].join("");
}

export const SLOTS_STYLE = `
.slots{border:1px solid var(--bezel);background:var(--panel);border-radius:12px;box-shadow:var(--shadow);padding:12px 14px;margin:0 0 16px}
.slots-h{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.slots-h .section-title{flex:1}
.slots-sum,.slots-note{color:var(--ink-dim);font-size:12px}
.slots-note{margin:6px 0 0}
.slot-row td{border-bottom:1px solid var(--track)}
.slot-row:last-child td{border-bottom:0}
.slots .live-grid td{padding:6px;overflow:hidden;text-overflow:ellipsis}
.slots .w-s{width:92px}.slots .w-who{width:34%;font-weight:600}
.slots .w-c{color:var(--ink-dim)}.slots .w-t{width:120px;text-align:right;color:var(--ink-dim)}
.slots-set{display:flex;gap:8px 18px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--track);margin-top:8px;padding-top:10px;font-size:12px}
.slots-set label{display:flex;gap:6px;align-items:center;color:var(--ink-dim)}
.slots-set select,.slots-set input{font:inherit;color:var(--ink);background:var(--panel-2);border:1px solid var(--bezel);border-radius:6px;padding:3px 6px}
.slots-set input{width:52px}
.slots-err{color:var(--crit)}
.prio{border-top:1px solid var(--track);margin-top:10px;padding-top:8px;font-size:12px}
.prio summary{cursor:pointer;display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:3px 0}
.prio summary::before{content:'▸';color:var(--ink-dim)}.prio[open] summary::before{content:'▾'}
.prio summary::-webkit-details-marker{display:none}
.pchip{border:1px solid var(--bezel);border-radius:999px;padding:1px 8px;background:var(--panel-2)}
.pchip.high{color:var(--hud);border-color:var(--hud)}.pchip.low{color:var(--ink-dim)}
.prio-list{max-height:380px;overflow:auto;margin-top:6px}
.prio-row{display:flex;justify-content:space-between;align-items:center;padding:5px 6px;border-top:1px solid var(--track)}
.prio-row:hover{background:var(--panel-2)}.prio-row>span:first-child{font-weight:600}
.lvl{display:inline-flex;border:1px solid var(--bezel);border-radius:7px;overflow:hidden}
.lvl button{font:inherit;font-size:11px;border:0;border-left:1px solid var(--bezel);background:var(--panel);color:var(--ink-dim);padding:3px 0;width:64px;cursor:pointer}
.lvl button:first-child{border-left:0}.lvl .on{font-weight:700;color:var(--ink);background:var(--track)}.lvl .on.high{background:var(--hud);color:#fff}
.lvl button:focus-visible{outline-offset:-2px}
`.trim();

/**
 * A tick replaces the page's content every few seconds: `sqSlots.keep()` before it says to leave the content alone
 * while a field of the box is being used, and gives back what restores the open list, its scroll and the focus.
 */
export const SLOTS_JS = `
(function(){
  var open=false;
  function q(s){return document.querySelector(s);}
  function post(change){fetch('/slots',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)}).then(function(r){return r.json();}).then(function(r){var e=q('[data-slots-err]');if(e)e.textContent=r.ok?'':r.message;},function(){var e=q('[data-slots-err]');if(e)e.textContent='Not saved: the dashboard did not answer.';});}
  document.addEventListener('toggle',function(e){if(e.target.matches&&e.target.matches('[data-prio-fold]'))open=e.target.open;},true);
  document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-prio]');if(!b)return;var p={};p[b.getAttribute('data-prio')]=b.getAttribute('data-level');post({priority:p});});
  document.addEventListener('change',function(e){var k=e.target.getAttribute&&e.target.getAttribute('data-slots-set');if(!k)return;var c={};c[k]=k==='mode'?e.target.value:Number(e.target.value);e.target.blur();post(c);});
  window.sqSlots={isOpen:function(){return open;},keep:function(){
    var a=document.activeElement;if(a&&a.getAttribute&&a.getAttribute('data-slots-set'))return null;
    var l=q('.prio-list'),top=l?l.scrollTop:0,p=a&&a.getAttribute&&a.getAttribute('data-prio'),v=p&&a.getAttribute('data-level'),err=(q('[data-slots-err]')||{}).textContent||'';
    return function(){var f=q('[data-prio-fold]');if(f){f.open=open;q('.prio-list').scrollTop=top;}var e=q('[data-slots-err]');if(e)e.textContent=err;
      if(p)document.querySelectorAll('[data-prio]').forEach(function(b){if(b.getAttribute('data-prio')===p&&b.getAttribute('data-level')===v)b.focus({preventScroll:true});});};
  }};
})();
`.trim();
