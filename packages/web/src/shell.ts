// The dashboard shell around Home, the panel iframes and the System tabs:
// header, styles and the client script for navigation and theme.
import { PANEL_CSS } from "@squadrant/shared";
import { esc } from "./esc.js";
import { icon, panelBadges } from "./home-render.js";
import type { PanelState } from "./panels.js";

/** Runs in <head>, before anything is painted, so the stored theme never flashes. */
export const THEME_BOOT = `try{var t=localStorage.getItem("sq-theme");if(t==="light"||t==="dark")document.documentElement.classList.add(t)}catch(e){}`;

const SYSTEM_TABS: Array<[string, string]> = [
  ["overview", "Overview"], ["projects", "Projects"], ["daemon", "Daemon"],
  ["environment", "Environment"], ["logs", "Logs"], ["live", "Live"],
];

export const SHELL_STYLE = `${PANEL_CSS}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans);display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
.sh-deck{display:flex;align-items:center;gap:22px;padding:10px 24px;background:var(--s1);border-bottom:1px solid var(--line);flex-wrap:wrap}
.sh-deck button{font:inherit;color:inherit;cursor:pointer}
.sh-brand{font:800 17px/1 var(--round);display:flex;align-items:center;gap:8px}
.led{width:10px;height:10px;border-radius:50%;background:var(--ink3)}
.led.live{background:var(--good)}.led.down{background:var(--crit)}
.sh-nav{display:flex;gap:2px;flex-wrap:wrap}
.sh-tab{border:0;background:none;padding:7px 12px;border-radius:9px;color:var(--ink2)!important;display:flex;gap:7px;align-items:center}
.sh-tab:hover{background:var(--s2)}.sh-tab.on{background:var(--s2);color:var(--ink)!important;font-weight:600}
.sh-cnt{font:700 11.5px/1 var(--round);background:var(--warn);color:#3a2600;border-radius:10px;padding:3px 7px}
.sh-cnt.err{background:var(--crit);color:#fff}
.sh-sys{position:relative}
.sh-menu{position:absolute;top:calc(100% + 4px);left:0;background:var(--s1);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.12);padding:4px;z-index:9;min-width:160px;display:flex;flex-direction:column}
.sh-menu button{border:0;background:none;padding:7px 10px;border-radius:7px;text-align:left}.sh-menu button:hover{background:var(--s2)}
.sh-status{margin-left:auto;color:var(--ink2);font-size:13px;display:flex;gap:10px;align-items:center}
.conn.live{color:var(--good-text)}.conn.down{color:var(--crit)}
.sh-theme{display:flex;background:var(--s2);border:1px solid var(--line);border-radius:9px;padding:2px;gap:2px}
.sh-theme button{border:0;background:none;border-radius:6px;padding:4px 9px;color:var(--ink2);font-size:12.5px;display:flex;gap:5px;align-items:center}
.sh-theme button.on{background:var(--s1);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.1)}
.sh-main{flex:1;display:flex;flex-direction:column;min-height:0;overflow:auto}
.sh-frame{flex:1;border:0;width:100%;background:var(--bg);min-height:100%}

.home{box-sizing:border-box;padding:26px 28px 40px;max-width:1400px;width:100%;display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:28px;align-content:start}
.home button{font:inherit;color:inherit;cursor:pointer}
.h-hello,.h-mods{grid-column:1/-1}
.h-hello h1{font:700 30px/1.15 var(--round);margin:0}.h-hello p{color:var(--ink2);margin:6px 0 0;font-size:15px}
.home h2{font:650 16px/1.3 var(--round);margin:0 0 12px}
.home h2 small{font:400 12.5px var(--sans);color:var(--ink3);margin-left:6px}
.h-box{background:var(--s1);border:1px solid var(--line);border-radius:16px;padding:18px 20px}
.h-empty{color:var(--ink2);margin:0;font-size:13px}
.h-needs{display:flex;flex-direction:column;gap:8px}
.h-need{display:grid;grid-template-columns:40px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--s1);text-align:left;width:100%}
.h-need:hover,.h-mod:hover{border-color:var(--ink3)}
.h-ic{width:40px;height:40px;border-radius:11px;display:grid;place-items:center}
.h-ic.attention{background:color-mix(in srgb,var(--warn) 22%,transparent);color:var(--warn-text)}
.h-ic.error{background:color-mix(in srgb,var(--crit) 16%,transparent);color:var(--crit)}
.h-ic.info{background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
.h-l{font-weight:600;display:block}.h-detail{display:block;color:var(--ink2);font-size:12.5px;overflow-wrap:anywhere}.h-from{color:var(--ink3);font-size:12px;display:flex;gap:8px;align-items:center}
.h-count{font:700 13px/1 var(--round);background:var(--s2);border-radius:8px;padding:3px 8px;color:var(--ink)}
.h-p{display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;padding:8px 0;border-top:1px solid var(--line);align-items:baseline;overflow-wrap:anywhere}
.h-p:first-child{border-top:0}
.h-rank{font:700 17px/1 var(--round);color:var(--ink3);text-align:center}
.h-ph{font:650 13px var(--round);color:var(--ink2);padding:8px 0 4px}
.h-pt{color:var(--ink2);font-size:13px;padding:4px 0;overflow-wrap:anywhere}
.h-mods{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;align-items:stretch}
.h-mod{text-align:left;display:flex;flex-direction:column}
.h-mod.err{border-color:var(--crit)}
.h-hd{display:flex;align-items:center;gap:8px;font:650 15px var(--round);margin-bottom:12px;width:100%}
.h-go{margin-left:auto;color:var(--ink3);font:400 12.5px var(--sans)}
.h-seg{display:flex;gap:2px;height:28px;border-radius:7px;overflow:hidden;width:100%}
.h-legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:10px;font-size:12.5px;color:var(--ink2)}
.h-legend span{display:flex;gap:6px;align-items:center}.h-legend i{width:10px;height:10px;border-radius:3px;display:block}
.h-legend b{color:var(--ink)}
.h-figs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;width:100%}
.h-legend+.h-figs{margin-top:12px}
.h-fig{background:var(--s2);border-radius:10px;padding:10px 12px;color:var(--ink2);font-size:12.5px}
.h-n{font:700 24px/1 var(--round);color:var(--ink);margin-bottom:4px}
.h-line{color:var(--ink2);font-size:12.5px;margin-top:8px;overflow-wrap:anywhere}
.h-err{color:var(--crit);font-size:13px;display:flex;gap:6px;align-items:flex-start}
.h-soon{border-style:dashed;background:transparent}.h-soon:hover{border-color:var(--line)}
.h-soon p{color:var(--ink2);margin:0;font-size:13px}
@media (max-width:1000px){.home{grid-template-columns:minmax(0,1fr)}}
`;

/** The header: brand, tabs (Home, one per panel, System), connection and theme. */
export function renderDeck(panels: PanelState[], port: string): string {
  const badges = panelBadges(panels);
  const tab = (go: string, ic: Parameters<typeof icon>[0], label: string, extra = "", on = false) =>
    `<button class="sh-tab${on ? " on" : ""}" data-go="${go}">${icon(ic, 17)}${label}${extra}</button>`;
  return [
    `<header class="sh-deck">`,
    `<div class="sh-brand"><span class="led" id="led"></span>squadrant</div>`,
    `<nav class="sh-nav">`,
    tab("home", "home", "Home", "", true),
    ...panels.map((p) => tab(`panel:${esc(p.id)}`, p.icon ?? "panel", esc(p.title), `<span data-badge="${esc(p.id)}">${badges[p.id]}</span>`)),
    `<div class="sh-sys">`,
    tab("system", "system", "System", `<span id="sys-name"></span> ▾`),
    `<div class="sh-menu" id="sys-menu" hidden>${SYSTEM_TABS.map(([id, label]) => `<button data-go="system:${id}">${label}</button>`).join("")}</div>`,
    `</div></nav>`,
    `<div class="sh-status"><span id="newer" hidden>New version. This page reloads once nothing is open or typed.</span><span class="conn" id="conn">connecting</span><span id="updated"></span><span>${esc(port)}</span></div>`,
    `<div class="sh-theme" role="group" aria-label="Theme">`,
    `<button data-theme-set="system" title="Follow the system setting">${icon("auto", 14)}Auto</button>`,
    `<button data-theme-set="light">${icon("sun", 14)}Light</button>`,
    `<button data-theme-set="dark">${icon("moon", 14)}Dark</button>`,
    `</div></header>`,
  ].join("");
}

export const SHELL_JS = `
(function(){
  var opened=0,at='home',build='';
  var home=document.getElementById('home'),sys=document.getElementById('sys'),frame=document.getElementById('frame'),menu=document.getElementById('sys-menu');
  function stored(){try{return localStorage.getItem('sq-theme')||'system';}catch(e){return 'system';}}
  var theme=stored();
  function setClass(el){el.classList.remove('light','dark');if(theme!=='system')el.classList.add(theme);}
  function themeFrame(){try{setClass(frame.contentDocument.documentElement);}catch(e){}}
  function applyTheme(){setClass(document.documentElement);themeFrame();document.querySelectorAll('[data-theme-set]').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-theme-set')===theme);});}
  function greet(){var h=new Date().getHours();var el=home.querySelector('[data-greet]');if(el)el.textContent=h<12?'Good morning':h<18?'Good afternoon':'Good evening';}
  function go(target,path){
    var cut=target.indexOf(':'),kind=cut<0?target:target.slice(0,cut),id=cut<0?'':target.slice(cut+1);
    at=target;
    home.hidden=kind!=='home';sys.hidden=kind!=='system';frame.hidden=kind!=='panel';
    if(kind==='panel'){
      var tab=document.querySelector('.sh-tab[data-go="'+target+'"]');frame.title=tab?tab.textContent:id;
      var q='?r='+(++opened)+(theme==='system'?'':'&theme='+theme);
      frame.src='/panel/'+encodeURIComponent(id)+'/'+q+(path?'#'+path:'');
    }else{frame.removeAttribute('src');}
    if(kind==='system'&&id){var inner=document.querySelector('#content [data-tab="'+id+'"]');if(inner){inner.click();document.getElementById('sys-name').textContent=': '+inner.textContent;}}
    document.querySelectorAll('.sh-tab').forEach(function(t){var g=t.getAttribute('data-go');t.classList.toggle('on',g===(kind==='system'?'system':target));});
    document.querySelector('.sh-main').scrollTop=0;
  }
  /** A panel opens another one, at a place of it: a fault its card, a card its fault. */
  window.sqGo=go;
  document.addEventListener('click',function(e){
    var t=e.target.closest?e.target:e.target.parentNode;
    var th=t.closest('[data-theme-set]');
    if(th){theme=th.getAttribute('data-theme-set');try{localStorage.setItem('sq-theme',theme);}catch(x){}applyTheme();return;}
    var el=t.closest('[data-go]'),target=el&&el.getAttribute('data-go');
    if(target==='system'){menu.hidden=!menu.hidden;return;}
    menu.hidden=true;
    if(target)go(target,el.getAttribute('data-path'));
    var inner=t.closest('#content [data-tab]');if(inner)document.getElementById('sys-name').textContent=': '+inner.textContent;
  });
  frame.addEventListener('load',themeFrame);
  /** A reload would lose this. Panels say so with their own window.sqHeld. */
  function held(){
    if(!menu.hidden||(window.sqSysHeld&&window.sqSysHeld()))return true;
    if(frame.hidden)return false;
    // A panel that cannot answer is waited for: leaving its tab frees the reload.
    try{var h=frame.contentWindow.sqHeld;return !!(h&&h());}catch(e){return true;}
  }
  /** The server's build, with every tick: a newer one loads the whole page again, on the same tab. */
  window.sqBuild=function(b){
    var newer=b!==build;document.getElementById('newer').hidden=!newer;
    if(!newer||held())return;
    var tab=at.indexOf('system')===0?document.querySelector('#content [data-tab].on'):null;
    try{sessionStorage.setItem('sq-tab',tab?'system:'+tab.getAttribute('data-tab'):at);}catch(e){} // storage off: the reload lands on Home
    try{var k=!frame.hidden&&frame.contentWindow.sqKeep;if(k)k();}catch(e){} // the panel loses only its filters and view
    location.reload();
  };
  /** Once, when every script of the page is in place. */
  window.sqBack=function(b){
    build=b;var t=null;
    try{t=sessionStorage.getItem('sq-tab');sessionStorage.removeItem('sq-tab');}catch(e){} // storage off: stay on Home
    if(t&&t!=='home'&&document.querySelector('[data-go="'+t+'"]'))go(t);
  };
  window.sqTick=function(d){
    home.innerHTML=d.homeHtml;greet();
    Object.keys(d.badges).forEach(function(id){var b=document.querySelector('[data-badge="'+id+'"]');if(b)b.innerHTML=d.badges[id];});
  };
  applyTheme();greet();
})();
`.trim();
