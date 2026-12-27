// t35: the styles of the Settings and Report views, from the approved prototype.
export const AUTO_STYLE = String.raw`
.views{align-self:center;margin-left:10px}.modeb{align-self:center}.modeb>span{display:inline-flex}
.scroll{flex:1;min-height:0;overflow-y:auto;padding-bottom:40px;margin-top:16px}
.set{max-width:1000px;display:flex;flex-direction:column;gap:14px}
.sec{background:var(--s1);border:1px solid var(--line);border-radius:16px;padding:16px 18px}
.sec.off>*:not(h2){opacity:.5}
.sec h2{font:650 16px var(--round);margin:0 0 2px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sec h2 .r{margin-left:auto;display:flex;gap:8px;align-items:center;font:400 12.5px var(--sans);min-width:0;overflow-wrap:anywhere}
.sec .hint{color:var(--ink2);margin:0 0 12px;font-size:13px}
.sec .q{margin-top:10px}.sec .q .acts{margin-top:8px}
.modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.mode{border:1px solid var(--line);background:var(--s1);color:inherit;border-radius:12px;padding:11px 13px;text-align:left;display:block}
.mode:hover{border-color:var(--ink3)}
.mode.on{border-color:var(--c);box-shadow:inset 0 0 0 1px var(--c);background:color-mix(in srgb,var(--c) 8%,var(--s1))}
.mode b{font:650 15px var(--round);display:flex;gap:7px;align-items:center}
.mode b i{width:10px;height:10px;border-radius:50%;background:var(--line);display:block}
.mode.on b i{background:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 30%,transparent)}
.mode span{display:block;color:var(--ink2);font-size:12.5px;margin-top:4px}
.b.k.auto{--c:var(--f-records)}.b.k.built{--c:var(--warn)}
.rrow{display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:12px;align-items:start;padding:11px 0;border-top:1px solid var(--line)}
.sec h2+.rrow{border-top:0}
.rrow .pos{font:700 12px/1 var(--round);background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:5px 0;text-align:center;color:var(--ink2);margin-top:1px}
.rrow .t{font:650 14.5px/1.3 var(--round);overflow-wrap:anywhere}
.rrow .t small{font:600 12px var(--mono);color:var(--ink3);margin-right:4px;white-space:nowrap}
.rrow .rsay{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:5px;font-size:12.5px;color:var(--ink2)}
.rrow .phs{margin-top:6px}
.rrow .rb{display:flex;gap:4px;align-items:center;flex-wrap:wrap;justify-content:flex-end;max-width:300px}
#addrun{border:1px solid var(--line);border-radius:8px;background:var(--s1);color:inherit;padding:4px 8px;max-width:100%}
.kv{display:grid;grid-template-columns:260px 110px minmax(0,1fr);gap:10px 14px;align-items:center;font-size:13.5px;margin-top:8px}
.kv>span:not(.h){white-space:nowrap}
.kv .h{color:var(--ink2);font-size:12.5px}
.in{width:74px;box-sizing:border-box;border:1px solid var(--line);border-radius:8px;padding:5px 8px;background:var(--s1);color:inherit}
.sw{position:relative;width:38px;height:22px;border-radius:999px;border:0;background:var(--ink3);padding:0}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .12s}
.sw.on{background:var(--good)}.sw.on::after{left:19px}
.two2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
.pt{font-size:13px}.pt h3{font:650 12.5px var(--round);color:var(--ink2);margin:12px 0 4px}.pt .two2 h3{margin-top:4px}
.pt ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
.pt li{display:flex;gap:8px;align-items:baseline;overflow-wrap:anywhere}.pt li code{font:600 12px var(--mono);color:var(--ink3);white-space:nowrap}
.yaml{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:10px;background:var(--s2);color:inherit;padding:10px 12px;font:12.5px/1.5 var(--mono);min-height:330px;resize:vertical;white-space:pre;overflow:auto;margin-top:8px}
.ymsg{font-size:12.5px;margin:8px 0 0;overflow-wrap:anywhere}.ymsg.bad{color:var(--crit);font-weight:600}.ymsg.ok{color:var(--good-text);font-weight:600}
.lnk{color:var(--accent);text-decoration:underline;border:0;background:none;padding:0}
.sec.last{padding:12px 18px}
.btn:disabled{opacity:.45;cursor:default}
.rep{max-width:920px;display:flex;flex-direction:column;gap:14px}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.tile{background:var(--s1);border:1px solid var(--line);border-radius:14px;padding:11px 14px}
.tile b{font:700 24px/1.1 var(--round);display:block;color:color-mix(in srgb,var(--c) 75%,var(--ink))}
.tile span{font-size:12.5px;color:var(--ink2)}
.rsec{font:650 12.5px var(--round);color:var(--ink2);margin:14px 0 4px;display:flex;gap:7px;align-items:center}
.rsec i{width:9px;height:9px;border-radius:3px;background:var(--c);display:block}
.ri{padding:7px 0;border-top:1px solid var(--line);font-size:13.5px}.rsec+.ri,.gsec+.ri{border-top:0}
.ri .hd{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.ri .hd b{font-weight:650;overflow-wrap:anywhere}
.ri .opens{cursor:pointer}.ri .opens:hover{text-decoration:underline}
.ri dl{display:grid;grid-template-columns:86px minmax(0,1fr);gap:3px 10px;margin:5px 0 0;font-size:13px}
.ri dt{color:var(--ink3)}.ri dd{margin:0;overflow-wrap:anywhere}
.ri p{margin:4px 0 0;color:var(--ink2);font-size:13px;overflow-wrap:anywhere;white-space:pre-wrap}
.yours{font:650 13.5px var(--round);margin:14px 0 0;padding:9px 12px;border-radius:10px;background:color-mix(in srgb,var(--warn) 14%,var(--s1));color:var(--warn-text)}
@media (max-width:860px){.modes,.two2,.tiles{grid-template-columns:minmax(0,1fr)}.tiles{grid-template-columns:1fr 1fr}.kv{grid-template-columns:minmax(0,1fr) 112px}.kv>span:not(.h){white-space:normal}.kv>label+span{white-space:nowrap!important}.kv .h{grid-column:1/-1}.rrow{grid-template-columns:26px minmax(0,1fr)}.rrow .rb{grid-column:2;justify-content:flex-start}.views{margin-left:0}}
`;
