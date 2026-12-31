// The classes of the prototype and of the dashboard it was drawn from; colours come from PANEL_CSS.
export const STYLE = String.raw`
:root{--f-know:#8b7be8}:root.dark{--f-know:#7a6bd6}
@media (prefers-color-scheme:dark){:root:not(.light){--f-know:#7a6bd6}}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans);display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
button,input{font:inherit;color:inherit}button{cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
svg{flex:none}
.pl{padding:22px 28px 0;display:flex;flex-direction:column;min-height:0;flex:1;box-sizing:border-box}
.pl-top{display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap}
.pl-top h1{font:700 30px/1.15 var(--round);margin:0}.pl-top p{color:var(--ink2);margin:4px 0 0;font-size:15px}
.pl-top .sp{margin-left:auto}.pl-top .seg,.pl-top .runl,.pl-top [data-run],.pl-top .pt-on{align-self:center}
.scroll{flex:1;min-height:0;overflow-y:auto;padding-top:16px}
.pt-wrap{max-width:1160px;display:flex;flex-direction:column;gap:14px;padding-bottom:70px}
.btn{border:1px solid var(--line);background:var(--s1);border-radius:10px;padding:7px 12px;font-weight:550;display:inline-flex;gap:6px;align-items:center;white-space:nowrap}
.btn:hover{border-color:var(--ink3)}.btn.pri{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.sm{padding:4px 9px;border-radius:8px;font-size:12.5px}.btn.ghost{border-color:transparent;background:none;color:var(--ink2)}
.btn:disabled{opacity:.45;cursor:default}
.seg{display:flex;background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:2px;gap:2px}
.seg button{border:0;background:none;border-radius:8px;padding:5px 11px;color:var(--ink2);display:flex;gap:6px;align-items:center}
.seg button.on{background:var(--s2);color:var(--ink);font-weight:600}
.lbl{color:var(--ink3);font-size:12.5px}
.pt-on{display:flex;align-items:center;gap:10px;font:650 14px var(--round)}
.sw{position:relative;width:38px;height:22px;border-radius:999px;border:0;background:var(--ink3);padding:0}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .12s}
.sw.on{background:var(--good)}.sw.on::after{left:19px}
.parts{display:flex;flex-wrap:wrap;gap:8px}
.part{display:inline-flex;gap:7px;align-items:center;border:1px solid var(--line);background:var(--s1);border-radius:999px;padding:5px 12px 5px 10px;font-size:13px}
.part i{width:9px;height:9px;border-radius:50%;background:var(--c)}.part small{color:var(--ink2)}
.g{--c:var(--good)}.w{--c:var(--warn)}.o{--c:var(--ink3)}.gr{--c:var(--f-records)}.l{--c:var(--accent)}.r{--c:var(--crit)}.pu{--c:var(--f-know)}
.fbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.find{display:flex;gap:8px;align-items:center;border:1px solid var(--line);background:var(--s1);border-radius:10px;padding:0 11px;flex:0 1 380px;color:var(--ink3)}
.find input{border:0;outline:0;background:none;color:var(--ink);padding:8px 0;flex:1;min-width:0}.find:focus-within{border-color:var(--accent)}
.rng{display:inline-flex;gap:7px;align-items:center;color:var(--ink2);font-size:13px}.rng input{border:1px solid var(--line);border-radius:10px;background:var(--s1);padding:6px 9px}
.pt-list{display:flex;flex-direction:column;gap:14px}
.sec{background:var(--s1);border:1px solid var(--line);border-radius:16px;padding:16px 18px}
.sec h2{font:650 16px var(--round);margin:0 0 2px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sec h2 .r{margin-left:auto;font:400 12.5px var(--sans)}
.hint{color:var(--ink2);margin:6px 0 0;font-size:13px}
.fr{display:grid;grid-template-columns:38px minmax(0,1fr) 236px 128px;gap:14px;align-items:center;padding:11px 0;width:100%;text-align:left;background:none;border:0;border-top:1px solid var(--line)}
.fr:first-of-type{border-top:0}.fr:hover .t{color:var(--accent)}
.fic{width:38px;height:38px;border-radius:11px;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 16%,transparent);color:color-mix(in srgb,var(--c) 75%,var(--ink))}
.fr .t{font:650 14.5px/1.3 var(--round);display:block;overflow-wrap:anywhere}
.fr .m{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px;align-items:center;font-size:12.5px;color:var(--ink2)}
.when{font-size:12.5px;color:var(--ink2);text-align:right}
.b{font-size:11.5px;line-height:1;border:1px solid var(--line);border-radius:6px;padding:3px 6px;color:var(--ink2);display:inline-flex;gap:4px;align-items:center;white-space:nowrap;max-width:100%;overflow:hidden}
.b.warn{border-color:transparent;background:color-mix(in srgb,var(--warn) 24%,transparent);color:var(--warn-text);font-weight:650}
.b.good{border-color:transparent;background:color-mix(in srgb,var(--good) 14%,transparent);color:var(--good-text);font-weight:650}
.b.soft{border-style:dashed}
.b.crit{border-color:transparent;background:color-mix(in srgb,var(--crit) 15%,transparent);color:var(--crit);font-weight:650}
.b.k{border-color:transparent;background:color-mix(in srgb,var(--c) 15%,transparent);color:color-mix(in srgb,var(--c) 65%,var(--ink));font-weight:600;text-decoration:none}
.b.k.ticket{--c:#2f7de1}.b.k.pr{--c:#8250df}.b.k.ours{--c:var(--f-know)}a.b:hover{text-decoration:underline}
.wait{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:12px}
.wc{border:1px solid color-mix(in srgb,var(--c) 55%,var(--line));background:color-mix(in srgb,var(--c) 9%,var(--s1));border-radius:14px;padding:13px 15px;display:flex;flex-direction:column;gap:7px;min-width:0}
.wc .hd{display:flex;gap:7px;align-items:center;flex-wrap:wrap;font:650 12.5px var(--round);color:color-mix(in srgb,var(--c) 60%,var(--ink))}
.wc h3{font:650 16px/1.3 var(--round);margin:0;overflow-wrap:anywhere}.wc p{margin:0;font-size:13.5px;overflow-wrap:anywhere}.wc .acts{margin-top:3px}
.mac{display:flex;gap:9px;align-items:center;border:1px solid var(--line);background:var(--s1);border-radius:14px;padding:11px 15px;font-size:13px;color:var(--ink2);flex-wrap:wrap}.mac b{color:var(--ink)}.mac>span{flex:1;min-width:240px;overflow-wrap:anywhere}
.mac.w{border-color:color-mix(in srgb,var(--c) 55%,var(--line));background:color-mix(in srgb,var(--c) 9%,var(--s1))}
a.btn{text-decoration:none;color:inherit}
.road{display:flex;gap:3px}.road i{height:7px;flex:1;border-radius:4px;background:var(--line)}.road i.d{background:var(--good)}.road i.n{background:var(--accent)}.road i.s{background:var(--warn)}
.roadl{font-size:12px;color:var(--ink2);margin-top:5px;display:block}.roadl b{color:var(--ink)}.droad{margin:12px 0}
.dl8{margin:6px 0 0;padding-left:20px;font-size:13.5px;color:var(--ink2);columns:2;column-gap:34px}.dl8 li{margin-bottom:4px;break-inside:avoid}
.drawer details{margin-top:5px}.drawer summary{cursor:pointer;color:var(--ink2);font-size:12.5px}.drawer details .ev{margin-top:6px}
.offb{border:1px dashed var(--line);border-radius:14px;padding:30px;text-align:center;color:var(--ink2)}
.kv{display:grid;grid-template-columns:260px 110px minmax(0,1fr);gap:10px 14px;align-items:center;font-size:13.5px;margin-top:8px}
.kv .h{color:var(--ink2);font-size:12.5px}
.in{width:74px;box-sizing:border-box;border:1px solid var(--line);border-radius:8px;padding:5px 8px;background:var(--s1)}
.q{border-radius:10px;background:color-mix(in srgb,var(--warn) 14%,var(--s1));padding:10px 12px;font-size:13px}
.q .who{font-size:11.5px;color:var(--warn-text);font-weight:650;display:flex;gap:5px;align-items:center;margin-bottom:2px}.q p{margin:0 0 7px}
.scrim{position:fixed;inset:0;background:rgba(10,14,20,.38);z-index:40;display:flex}
.drawer{position:relative;margin-left:auto;width:560px;max-width:100%;background:var(--s1);border-left:1px solid var(--line);height:100%;overflow-y:auto;padding:26px 28px;box-sizing:border-box}
.drawer:focus{outline:0}.drawer h2{font:700 22px/1.2 var(--round);margin:0 30px 10px 0;overflow-wrap:anywhere}
.x{position:absolute;right:22px;top:22px;border:0;background:none;color:var(--ink2);padding:4px;border-radius:7px}.x:hover{background:var(--s2)}
.dh{display:flex;gap:8px;align-items:center;margin:4px 0 14px;flex-wrap:wrap}
.drawer dl{display:grid;grid-template-columns:96px minmax(0,1fr);gap:7px 12px;margin:14px 0;font-size:13.5px}.drawer dt{color:var(--ink3)}.drawer dd{margin:0;overflow-wrap:anywhere}
.sub2{font:650 13px var(--round);color:var(--ink2);margin:16px 0 4px}
.ev{background:var(--s2);border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin-bottom:8px;font:12px/1.55 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.steps{margin:9px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:12.5px;color:var(--ink2)}
.steps li{display:flex;gap:8px;align-items:flex-start;overflow-wrap:anywhere}
.steps i{flex:none;width:12px;height:12px;margin-top:3px;border-radius:50%;background:var(--good)}
.acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:18px;align-items:center}
.acts input{border:1px solid var(--line);border-radius:8px;background:var(--s1);padding:5px 8px;flex:1;min-width:140px}
.toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#1a2230;color:#fff;border-radius:10px;padding:9px 15px;z-index:60;font-size:13.5px;max-width:min(560px,calc(100% - 40px))}
@media (max-width:860px){.pl{padding:16px 14px 0}.fr{grid-template-columns:38px minmax(0,1fr)}.fr>:nth-child(n+3){grid-column:2;text-align:left}.fr>:empty{display:none}.dl8{columns:1}.wait{grid-template-columns:minmax(0,1fr)}.kv{grid-template-columns:minmax(0,1fr) 110px}.kv .h{grid-column:1/-1}}
`;
