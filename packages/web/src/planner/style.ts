// #1269: the Planner page's styles, taken over from the approved prototype. Colours come from PANEL_CSS.
export const PLANNER_STYLE = String.raw`
:root{--f-know:#8b7be8}:root.dark{--f-know:#7a6bd6}
@media (prefers-color-scheme:dark){:root:not(.light){--f-know:#7a6bd6}}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans);display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
button,select,input,textarea{font:inherit;color:inherit}
button{cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
svg{flex:none}
.sh-cnt{font:700 11.5px/1 var(--round);background:var(--warn);color:#3a2600;border-radius:10px;padding:3px 7px}
.later{margin:80px auto;max-width:520px;text-align:center;color:var(--ink2)}
.pl{padding:22px 28px 0;display:flex;flex-direction:column;min-height:0;flex:1;box-sizing:border-box}
.pl-top{display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap}
.pl-top h1{font:700 30px/1.15 var(--round);margin:0}
.pl-top p{color:var(--ink2);margin:4px 0 0;font-size:15px}
.pl-top .sp{margin-left:auto}
.btn{border:1px solid var(--line);background:var(--s1);border-radius:10px;padding:7px 12px;font-weight:550;display:inline-flex;gap:6px;align-items:center;white-space:nowrap}
.btn:hover{border-color:var(--ink3)}
.btn.pri{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.sm{padding:4px 9px;border-radius:8px;font-size:12.5px}
.btn.ghost{border-color:transparent;background:none;color:var(--ink2)}
.btn:disabled{opacity:.45;cursor:not-allowed}
a.btn,.drawer a.btn{color:inherit;text-decoration:none}
.pl-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:16px 0 14px}
.seg{display:flex;background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:2px;gap:2px}
.seg button{border:0;background:none;border-radius:8px;padding:5px 11px;color:var(--ink2);display:flex;gap:6px;align-items:center}
.seg button.on{background:var(--s2);color:var(--ink);font-weight:600}
.lbl{color:var(--ink3);font-size:12.5px}
.chip{border:1px solid var(--line);background:var(--s1);border-radius:999px;padding:4px 11px 4px 8px;display:inline-flex;gap:6px;align-items:center;color:var(--ink2)}
.chip i{width:10px;height:10px;border-radius:3px;display:block;background:var(--c)}
.chip.on{color:var(--ink);font-weight:600;border-color:var(--c)}
.chip:not(.on) i{background:var(--line)}

.board{display:grid;grid-template-columns:repeat(5,minmax(208px,1fr));gap:12px;flex:1;min-height:0;overflow-x:auto;padding-bottom:18px}
.col{background:color-mix(in srgb,var(--s1) 55%,transparent);border:1px solid var(--line);border-radius:16px;display:flex;flex-direction:column;min-height:300px;min-width:0}
.col.over{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 7%,var(--s1))}
.col.no{border-color:var(--crit);border-style:dashed}
.col-h{display:flex;align-items:center;gap:8px;padding:12px 12px 8px;font:650 15px var(--round);position:relative}
.col-h .n{font:700 12px/1 var(--round);background:var(--s2);border-radius:8px;padding:3px 7px;color:var(--ink2)}
.col.w .col-h .n{background:var(--warn);color:#3a2600}
.col-h .fb{margin-left:auto;border:0;background:none;border-radius:7px;padding:4px;color:var(--ink3);display:grid;place-items:center}
.col-h .fb:hover{background:var(--s2);color:var(--ink)}
.col-h .fb.set{color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent)}
.col-f{margin:0 12px 8px;display:flex;gap:6px;align-items:center;font-size:12px;color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);border-radius:8px;padding:3px 4px 3px 8px;align-self:flex-start}
.col-f button{border:0;background:none;color:inherit;padding:0 4px;font-size:14px;line-height:1}
.menu{position:absolute;top:calc(100% - 4px);right:8px;background:var(--s1);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:4px;z-index:20;min-width:170px;display:flex;flex-direction:column;font:400 13.5px var(--sans)}
.menu button{border:0;background:none;padding:7px 10px;border-radius:7px;text-align:left;display:flex;gap:8px;align-items:center}
.menu button:hover{background:var(--s2)}.menu button.on{font-weight:650}
.menu small{color:var(--ink3);padding:6px 10px 2px}
.col-b{padding:0 10px 10px;display:flex;flex-direction:column;gap:10px;overflow-y:auto;flex:1}
.empty{color:var(--ink3);font-size:12.5px;text-align:center;padding:18px 8px;border:1px dashed var(--line);border-radius:12px}

.card{flex:none;background:var(--s1);border:1px solid var(--line);border-radius:14px;overflow:hidden;cursor:grab;position:relative}
.card:hover{border-color:var(--ink3)}
.card.drag{opacity:.4}
.card.pend{border-style:dashed;border-color:var(--ink3);background:transparent;cursor:default}
.card.pend .band{background:transparent;border-bottom:1px dashed var(--line)}
.card.pend .ct,.card.pend .bd{opacity:.55}
.card.pend.fail{border-color:var(--crit)}
.card.going{border-style:dashed;border-color:var(--ink3)}
.card.going .band{border-bottom:1px dashed var(--line)}
.card.going.fail{border-color:var(--crit)}
.steps span,.runs li{overflow-wrap:anywhere;min-width:0}
.runs{margin:0 0 12px;padding-left:22px;color:var(--ink2)}
.q .bd{margin-top:7px}
.q p.why{margin:6px 0 0;font-size:12.5px;overflow-wrap:anywhere}
.steps{margin:9px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:12.5px;color:var(--ink2)}
.steps li{display:flex;gap:8px;align-items:flex-start}
.steps b{color:var(--ink);font-weight:650}
.steps i{flex:none;width:12px;height:12px;margin-top:3px;border-radius:50%;box-sizing:border-box;border:2px solid var(--line)}
.steps .ok i{border-color:var(--good);background:var(--good)}
.steps .run i{border-top-color:var(--accent)}
.steps .fail{color:var(--ink)}.steps .fail i{border-color:var(--crit);background:var(--crit)}
.steps .wait{opacity:.5}
.steps em.who{font-style:normal;font-size:11px;color:var(--ink3);border:1px solid var(--line);border-radius:999px;padding:0 6px;margin-left:6px;white-space:nowrap}
.steps .fail em.who{border-color:var(--crit);color:var(--crit)}
.runh{margin:9px 0 -3px;font-size:11.5px;font-weight:650;color:var(--ink2)}
.b.k.pr.draft{border-style:dashed}
.fnd{list-style:none;margin:4px 0 7px;padding:0;display:grid;gap:7px}.fnd li{overflow-wrap:anywhere}.fnd code{font-size:11.5px}.fnd .w{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.fnd em{font-style:normal;font-size:11.5px;color:var(--ink2)}.q .ln{color:inherit}
.q .told{font-size:11.5px;color:var(--ink2);margin:0}
.keep{font-size:12px;font-weight:650;margin:6px 0 0;color:var(--good-text)}
.kbar i.review{background:var(--f-records)}
.sub{border:1px solid var(--line);border-radius:14px;overflow:hidden;margin-bottom:10px;cursor:pointer}
.sub:hover{border-color:var(--ink3)}
.drawer a{color:var(--accent);cursor:pointer;text-decoration:underline}
.dh{display:flex;gap:8px;align-items:center;margin:4px 0 14px;flex-wrap:wrap}
.item[data-openc]{cursor:pointer}.item.un b::after{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--accent);margin-left:7px}
.mono{font-family:var(--mono);font-size:12.5px}
.par{font-size:11.5px;color:var(--ink2);margin-bottom:4px;cursor:pointer;display:flex;gap:5px;align-items:baseline;overflow-wrap:anywhere}
.par:hover{color:var(--accent)}
.crumb{display:inline-block;font-size:13px;margin-bottom:10px}
.pl-body{display:flex;gap:12px;flex:1;min-height:0}
.pl-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.goals{display:flex;flex-direction:column;gap:10px;width:236px;flex:none;overflow-y:auto;padding-bottom:18px;box-sizing:border-box}
.goals.fold{width:46px;align-items:center}
.gs-h{display:flex;align-items:center;gap:7px;font:650 15px var(--round);padding:2px 2px 0}
.gs-h button{margin-left:auto}
.rail{border:1px solid var(--line);background:var(--s1);border-radius:10px;width:38px;padding:7px 0;display:flex;flex-direction:column;align-items:center;gap:4px;font:700 12px var(--round)}
.rail:hover{border-color:var(--ink3)}
.rail i{width:10px;height:10px;border-radius:3px;background:var(--c);display:block}
.gx{position:absolute;top:5px;right:5px;border:0;background:none;color:var(--ink3);padding:3px;border-radius:6px;display:grid;place-items:center}
.gx:hover{background:var(--s2);color:var(--ink)}
.gnote{display:flex;gap:8px;align-items:center;margin-bottom:10px;padding:6px 10px;border-radius:10px;background:color-mix(in srgb,var(--c) 12%,var(--s1));border:1px solid color-mix(in srgb,var(--c) 45%,var(--line));font-size:13px;flex-wrap:wrap}
.gnote button{margin-left:auto}
.h-count{font:700 12px/1 var(--round);background:var(--s2);border-radius:8px;padding:3px 7px;color:var(--ink)}
.goal.drag{opacity:.4}
.card.gdrop,.gg.gdrop{outline:2px dashed var(--accent);outline-offset:2px}
.gev{margin:0 0 8px 44px;font-size:12.5px;color:var(--ink2);display:flex;flex-direction:column;gap:2px}
.gev span{display:inline-block;width:84px;color:var(--ink3)}
.gsec{font:650 13px var(--round);color:var(--ink2);margin:16px 0 2px}
.gg{background:color-mix(in srgb,var(--s1) 55%,transparent);border:1px solid var(--line);border-radius:14px;padding:9px 10px 10px;min-width:0}
.gg-h{display:flex;align-items:center;gap:7px;font:650 13.5px var(--round);margin-bottom:7px;white-space:nowrap}
.col-h{white-space:nowrap}
.b{max-width:100%;box-sizing:border-box;overflow:hidden}
.gg-h i{width:9px;height:9px;border-radius:3px;background:var(--c);display:block}
.gg-h .r{margin-left:auto;display:flex;gap:4px}
.gl{display:flex;flex-wrap:wrap;gap:7px;align-items:flex-start}
.goal{border:1px solid var(--line);background:var(--s1);border-radius:11px;padding:7px 10px;text-align:left;flex:1 1 170px;min-width:0;cursor:pointer;box-sizing:border-box}
.goal:hover{border-color:var(--ink3)}
.goal.on{border-color:var(--c);box-shadow:inset 0 0 0 1px var(--c)}
.goal.drop{border-color:var(--c);border-style:dashed;background:color-mix(in srgb,var(--c) 12%,var(--s1))}
.goal.late{border-color:var(--warn)}
.goal>b{display:flex;gap:5px;align-items:baseline;font:650 13.5px/1.3 var(--round);overflow-wrap:anywhere}
.goal.done>b{color:var(--ink2)}
.gm{display:flex;gap:8px;align-items:center;margin-top:5px;font-size:11.5px;color:var(--ink2);flex-wrap:wrap}
.gbar{flex:none;width:54px;height:5px;border-radius:3px;background:var(--line);overflow:hidden}.gbar i{display:block;height:100%;background:var(--c)}
.ga{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
.phs,.gw{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
.ph{--p:var(--f-unsorted);display:inline-flex;gap:4px;align-items:center;font:650 11.5px/1 var(--round);border-radius:7px;padding:3px 6px 3px 3px;background:color-mix(in srgb,var(--p) 14%,transparent);color:color-mix(in srgb,var(--p) 60%,var(--ink))}
.ph b{display:grid;place-items:center;min-width:15px;height:15px;border-radius:5px;background:var(--p);color:var(--s1);font-size:10.5px}
.ph.through{--p:var(--good)}.ph.running{--p:var(--f-plans)}.ph.ready{--p:var(--warn)}.ph.ready b{color:#1a2230}
.drawer select{border:1px solid var(--line);border-radius:8px;background:var(--s1);padding:4px 8px;max-width:100%}
.goals .gl{flex-direction:column;flex-wrap:nowrap;align-items:stretch}
.goals .goal{flex:none;position:relative;padding-right:30px}
@media (max-width:900px){.pl-body{flex-direction:column}.goals{width:auto;max-height:38vh}.goals.fold{width:auto;flex-direction:row}}
.stp{font:700 11px/1 var(--round);background:var(--s2);border:1px solid var(--line);border-radius:6px;padding:2px 6px;color:var(--ink);white-space:nowrap}
@media (prefers-reduced-motion:no-preference){.steps .run i{animation:spin .9s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}}
.band{display:flex;align-items:center;gap:8px;padding:7px 10px;background:color-mix(in srgb,var(--c) 16%,var(--s1));color:color-mix(in srgb,var(--c) 70%,var(--ink))}
.band .st{font:700 12px/1 var(--round);background:var(--s1);border-radius:7px;padding:4px 8px;display:flex;gap:6px;align-items:center;color:var(--ink)}
.band .st i{width:8px;height:8px;border-radius:50%;background:var(--c);display:block}
.band .st.live i{box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 30%,transparent)}
.band .ago{font-size:11.5px;color:var(--ink2);margin-left:auto}
.band .dot{width:9px;height:9px;border-radius:50%;background:var(--accent)}
.cb{padding:9px 11px 10px}
.ct{font:650 14.5px/1.3 var(--round);margin:0 0 7px;overflow-wrap:anywhere}
.num{font:600 12px var(--mono);color:var(--ink3);margin-right:2px}
.search{border:1px solid var(--line);background:var(--s1);border-radius:10px;padding:6px 10px;width:230px;max-width:100%}
.bd{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.b{font-size:11.5px;line-height:1;border:1px solid var(--line);border-radius:6px;padding:3px 6px;color:var(--ink2);display:inline-flex;gap:4px;align-items:center;white-space:nowrap}
/* t79: a pill that ends with a session state wraps instead of being cut. */
.b.k.rel,.gw.lv .b{white-space:normal;line-height:1.3}
.b.p{border-color:color-mix(in srgb,var(--c) 55%,var(--line));background:color-mix(in srgb,var(--c) 10%,transparent);color:var(--ink);font-weight:600}
.b.warn{border-color:transparent;background:color-mix(in srgb,var(--warn) 24%,transparent);color:var(--warn-text);font-weight:650}
.b.crit{border-color:transparent;background:color-mix(in srgb,var(--crit) 15%,transparent);color:var(--crit);font-weight:650}
.b.good{border-color:transparent;background:color-mix(in srgb,var(--good) 14%,transparent);color:var(--good-text);font-weight:650}
.b.soft{border-style:dashed}
/* One colour per kind, so the badges of a card are told apart at a glance. */
.b.k{--c:var(--ink3);border-color:transparent;background:color-mix(in srgb,var(--c) 15%,transparent);color:color-mix(in srgb,var(--c) 65%,var(--ink));font-weight:600}
.b.k.ticket{--c:#2f7de1}.b.k.ticket.closed{--c:var(--ink3)}.b.k.wt{--c:#0f9488}.b.k.live{--c:#0b8a5f}.b.k.live.old{--c:#b7791f}.b.k.hard{--c:#d6336c}
.b.k.patrol{--c:#8b7be8}
.b.k.pr.open{--c:#1f9d4d}.b.k.pr.merged{--c:#8250df}.b.k.pr.closed{--c:#cf222e}
.q{margin:9px 0 0;border-radius:10px;background:color-mix(in srgb,var(--warn) 14%,var(--s1));padding:8px 9px;font-size:13px}
.q .who{font-size:11.5px;color:var(--warn-text);font-weight:650;display:flex;gap:5px;align-items:center;margin-bottom:2px}
.q p{margin:0 0 7px;overflow-wrap:anywhere}
.q textarea{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:8px;background:var(--s1);padding:6px 8px;resize:vertical;min-height:54px;margin-bottom:6px}
.q .typed{font-size:11.5px;color:var(--ink2);margin:0 0 6px}
.kids{margin-top:9px;display:flex;align-items:center;gap:7px;font-size:12px;color:var(--ink2)}
.kbar{display:flex;gap:2px;flex:1;height:6px;max-width:90px}.kbar i{flex:1;border-radius:3px;background:var(--line)}
.kbar i.done{background:var(--good)}.kbar i.working{background:var(--accent)}.kbar i.blocked{background:var(--warn)}
.acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}

.scrim{position:fixed;inset:0;background:rgba(10,14,20,.38);z-index:40;display:flex}
.drawer{margin-left:auto;--drawer-normal:480px;background:var(--s1);border-left:1px solid var(--line);height:100%;overflow-y:auto;padding:26px 28px;box-sizing:border-box}
.drawer h2{font:700 22px/1.2 var(--round);margin:0 30px 10px 0}
.x{position:absolute;right:22px;top:22px;border:0;background:none;color:var(--ink2);padding:4px;border-radius:7px}
.x:hover{background:var(--s2)}
.drawer .desc{color:var(--ink2);margin:14px 0}
.drawer .desc,.drawer .msg p,.drawer .q p{max-width:80ch}
.rows{display:grid;grid-template-columns:104px minmax(0,1fr);gap:9px 12px;margin:16px 0;font-size:13.5px}
.rows dt{color:var(--ink3)}.rows dd{margin:0;overflow-wrap:anywhere}
.tabs{display:flex;gap:2px;border-bottom:1px solid var(--line);margin:22px 0 12px}
.tabs button{border:0;background:none;padding:7px 11px;color:var(--ink2);border-bottom:2px solid transparent;margin-bottom:-1px}
.tabs button.on{color:var(--ink);font-weight:650;border-color:var(--accent)}
.item{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}
.item:first-child{border-top:0}
.ic{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 16%,transparent);color:var(--c)}
.item b{display:block;font-weight:600}.item span{color:var(--ink2);font-size:12.5px}
.item time{color:var(--ink3);font-size:12px}
.msg{padding:8px 0;border-top:1px solid var(--line);font-size:13px}.msg:first-child{border-top:0}
.msg .h{display:flex;gap:8px;color:var(--ink3);font-size:12px}.msg .h b{color:var(--ink)}
.modal{margin:auto;width:min(520px,calc(100% - 32px));background:var(--s1);border:1px solid var(--line);border-radius:18px;padding:24px 26px;position:relative;box-shadow:0 18px 50px rgba(0,0,0,.25)}
.modal h2{font:700 20px var(--round);margin:0 0 14px}
.f{display:block;margin-bottom:13px}.f>span{display:block;font-weight:600;font-size:13px;margin-bottom:4px}.f small{color:var(--ink3);font-weight:400}
.f input[type=text],.f textarea,.f select,.f input[type=date]{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:9px;background:var(--s1);padding:8px 10px}
.f textarea{min-height:76px;resize:vertical}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.chk{display:flex;gap:9px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:16px}
.chk.off{opacity:.55}.chk small{display:block;color:var(--ink2)}
.foot{display:flex;gap:8px;justify-content:flex-end}

.butler-b{position:fixed;right:24px;bottom:22px;z-index:30;border-radius:999px;padding:10px 16px;box-shadow:0 6px 20px rgba(0,0,0,.18)}
.butler{position:fixed;right:24px;bottom:22px;z-index:30;width:min(380px,calc(100% - 32px));height:min(520px,calc(100% - 110px));background:var(--s1);border:1px solid var(--line);border-radius:18px;box-shadow:0 14px 44px rgba(0,0,0,.24);display:flex;flex-direction:column;overflow:hidden}
.bu-h{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line);font:650 15px var(--round)}
.bu-h select{border:1px solid var(--line);border-radius:8px;background:var(--s1);padding:3px 6px;font:500 13px var(--sans)}
.bu-h .x{position:static;margin-left:auto}
.bu-log{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:9px}
.say{max-width:88%;padding:8px 11px;border-radius:13px;font-size:13.5px;overflow-wrap:anywhere}
.say.me{align-self:flex-end;background:var(--accent);color:#fff;border-bottom-right-radius:4px}
.say.it{align-self:flex-start;background:var(--s2);border-bottom-left-radius:4px}
.say ul{margin:4px 0 0;padding-left:17px}.say a{color:var(--accent);cursor:pointer;text-decoration:underline}
.bu-q{display:flex;gap:6px;flex-wrap:wrap;padding:0 14px 8px}
.bu-in{display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--line)}
.bu-in input{flex:1;border:1px solid var(--line);border-radius:9px;background:var(--s1);padding:8px 10px;min-width:0}
.toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#1a2230;color:#fff;border-radius:10px;padding:9px 15px;z-index:60;font-size:13.5px;max-width:min(560px,calc(100% - 40px));box-shadow:0 8px 24px rgba(0,0,0,.25)}
:root.dark .toast{background:#eceef2;color:#121418}
.toast .btn{color:var(--ink)}
@media (prefers-reduced-motion:no-preference){.drawer.anim{animation:in .16s ease-out}@keyframes in{from{transform:translateX(24px);opacity:0}}}
@media (max-width:760px){.pl{padding:16px 14px 0}.board{grid-template-columns:repeat(5,82vw)}.sh-status{display:none}}
/* what the prototype did not have to show */
.band{gap:6px}.band .st{white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}.band .st i,.band .dot,.band .ago{flex:none}.band .ago{white-space:nowrap}
.band.long{box-sizing:border-box;min-height:34px;gap:4px;padding-left:7px;padding-right:7px}.band.long .st{font-size:11px;padding:4px 6px;gap:4px}.band.long .ago{font-size:11px}
.gev>div{display:flex}.gev span{flex:none}
.kids{flex-wrap:wrap}.kids>span{white-space:nowrap}
.pl-top p.down{color:var(--crit)}
.mgl{max-height:320px;overflow:auto;margin:12px 0 16px;border:1px solid var(--line);border-radius:10px}.mgl .lbl{padding:0 12px}
.mgr{display:flex;width:100%;gap:12px;align-items:center;justify-content:space-between;border:0;border-bottom:1px solid var(--line);background:none;color:inherit;text-align:left;padding:10px 12px;font:400 14px var(--sans);cursor:pointer}.mgr:last-child{border-bottom:0}.mgr:hover{background:var(--s2)}
.mgr em{font-style:normal;color:var(--ink2);font-size:12.5px;white-space:nowrap;display:flex;gap:8px;align-items:center}
.mg{display:flex;flex-direction:column;gap:8px;align-items:flex-start;margin-bottom:14px}.mgc{box-sizing:border-box;width:100%;border:1px solid var(--line);border-radius:10px;padding:10px 12px}.mgc small{display:block;color:var(--ink2);margin-bottom:2px}.mgc.go{border-style:dashed}
.menu .sep{border-top:1px solid var(--line);margin:4px 0}
.mv{position:relative;display:inline-block}.mv .menu{left:0;right:auto;top:calc(100% + 4px)}
.desc{white-space:pre-wrap;overflow-wrap:anywhere}
.msg{overflow-wrap:anywhere}.msg p{margin:0;white-space:pre-wrap}
.msg .crit{color:var(--crit)}
.q p,.say{white-space:pre-wrap}
.q.soft{background:var(--s2)}.q.soft .who{color:var(--ink2)}
.q.bad{background:color-mix(in srgb,var(--crit) 10%,var(--s1))}.q.bad .who{color:var(--crit)}
.q.fin{background:color-mix(in srgb,var(--f-records) 12%,var(--s1))}.q.fin .who{color:var(--good-text)}
a.b{text-decoration:none;cursor:pointer}a.b:hover{text-decoration:underline;border-color:currentColor}.drawer a.b{color:var(--ink2)}.drawer a.b:not(:hover){text-decoration:none}.drawer a.b.k{color:color-mix(in srgb,var(--c) 65%,var(--ink))}
.drawer a.item{color:inherit;text-decoration:none}.drawer button.item{width:100%;border-width:1px 0 0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}.drawer button.item:first-child{border-top:0}.drawer a.item:hover b,.drawer button.item:hover b{text-decoration:underline}
.drawer input[type=date]{border:1px solid var(--line);border-radius:8px;background:var(--s1);padding:2px 8px;margin-left:6px}
.drawer:focus{outline:0}
/* one goal in the drawer (t64) */
.glive{margin:14px 0 0;font-size:12.5px}.glive .bd{margin-top:6px;align-items:center}.glive p{margin:6px 0 0;color:var(--ink2);overflow-wrap:anywhere}
.gdf{margin:16px 0 0}.gdf textarea{min-height:0}.drawer .gdf input[type=date]{margin-left:0;padding:8px 10px;border-radius:9px}.drawer .gdf select{padding:8px 10px;border-radius:9px;height:39px}
.gc{border:1px solid var(--line);border-radius:11px;padding:9px 11px;margin:7px 0;cursor:pointer}.gc:hover{border-color:var(--ink3)}
.gc>b{display:block;font:650 14px/1.35 var(--round);margin-bottom:6px;overflow-wrap:anywhere}
.gc-r{margin-left:auto;display:flex;gap:2px;align-items:center}.drawer .gc select{font-size:12px;padding:2px 6px}
.gadd .mgl{margin:0 0 12px}.gadd .dh{margin:0 0 8px}.gadd .search{flex:1}
.item b a .num{text-decoration:none}.b .num{font-size:11px;margin-right:0}
.hid{border:0;font-size:12px;color:var(--warn-text);background:color-mix(in srgb,var(--warn) 24%,transparent);border-radius:8px;padding:4px 9px;margin:0 12px 8px;align-self:flex-start;text-align:left;font-weight:650}
`;
