// The Documents page's stylesheet and browser script. Plain text to the build: no framework, no network requests.
// The script reads its data from <script type="application/json" id="data"> (see page.ts).

import { DRAWER_RESIZE_SCRIPT } from "@squadrant/shared";
import { SETTINGS_SCRIPT } from "./page-settings.js";

export const PAGE_STYLE = String.raw`
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans)}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
h1{font:700 26px/1.2 var(--round);margin:0}
h2{font:650 16px/1.3 var(--round);margin:0 0 10px}
.wrap{padding:22px 28px 60px;max-width:1500px}
.sub{color:var(--ink2);margin:2px 0 0}
.head{display:flex;align-items:flex-end;gap:16px;margin-bottom:18px;flex-wrap:wrap}
.recon{margin-left:auto;display:flex;align-items:center;gap:8px;color:var(--ink2);font-size:13px}
.recon .ok{color:var(--good-text);display:flex}
.btn{border:1px solid var(--line);background:var(--s1);border-radius:8px;padding:6px 12px;text-decoration:none;color:var(--ink);display:inline-block}
.btn:hover{border-color:var(--accent)}
[hidden]{display:none!important}
.needs{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:26px}
.need{display:flex;gap:14px;align-items:center;text-align:left;background:var(--s1);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.need:hover{border-color:var(--ink3)}
.need .ic{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;flex:none}
.need.sort .ic{background:color-mix(in srgb,var(--warn) 22%,transparent);color:var(--warn-text)}
.need.del .ic{background:color-mix(in srgb,var(--serious) 22%,transparent);color:var(--serious)}
.need.miss .ic{background:color-mix(in srgb,var(--crit) 16%,transparent);color:var(--crit)}
.need.none .ic{background:var(--s2);color:var(--ink3)}
.need .n{font:700 28px/1 var(--round)}.need .l{font-weight:600}.need .h{color:var(--ink2);font-size:12.5px}
.need.on{border-color:var(--ink);box-shadow:0 0 0 1px var(--ink)}
.layout{display:grid;grid-template-columns:250px minmax(0,1fr);gap:26px;align-items:start}
.rail{position:sticky;top:12px;display:flex;flex-direction:column;gap:18px;max-height:calc(100vh - 24px);overflow:auto}
.facet h4{font:650 13px var(--sans);margin:0 0 8px;display:flex;justify-content:space-between;align-items:center}
.facet h4 button{border:0;background:none;color:var(--accent);font-size:12px;padding:0}
.opt{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:7px;cursor:pointer;font-size:13.5px}
.opt:hover{background:var(--s2)}.opt .n{margin-left:auto;color:var(--ink3);font-size:12px}
.opt input{accent-color:var(--accent);margin:0}
.opt.zero{color:var(--ink3)}
.opt .sw{width:10px;height:10px;border-radius:3px;background:var(--c);flex:none}
.grp>.opt{font-weight:600}.grp .kids{margin-left:22px;display:none}.grp.open .kids{display:block}
.caret{border:0;background:none;padding:0 2px;color:var(--ink3);width:16px;transition:transform .15s}.grp.open .caret{transform:rotate(90deg)}
.bars{display:flex;flex-direction:column;gap:9px}
.bar{display:grid;grid-template-columns:96px 1fr 54px;gap:8px;align-items:center;font-size:12.5px}
.bar .nm{display:flex;gap:6px;align-items:center;white-space:nowrap;overflow:hidden}.bar .nm svg{color:var(--c);flex:none}
.track{height:10px;border-radius:5px;background:var(--s2);overflow:hidden}
.fill{display:block;height:100%;background:var(--seq);border-radius:0 4px 4px 0}
.bar .v{text-align:right;color:var(--ink2)}
.tools{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.search{flex:1;min-width:220px;display:flex;align-items:center;gap:8px;background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:0 12px}
.search:focus-within{border-color:var(--accent)}
.search input{border:0;background:none;color:var(--ink);font:inherit;padding:9px 0;flex:1;min-width:0;outline:none}
.dd{position:relative}
.ddbtn{display:flex;gap:8px;align-items:center;border:1px solid var(--line);background:var(--s1);border-radius:10px;padding:8px 12px;min-width:190px}
.ddbtn .v{font-weight:600}.ddbtn .ar{margin-left:auto;color:var(--ink3)}
.ddmenu{position:absolute;top:calc(100% + 6px);left:0;z-index:15;background:var(--s1);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.15);padding:8px;min-width:240px;max-height:60vh;overflow:auto;display:none}
.dd.open .ddmenu{display:block}
.ddmenu .acts{display:flex;justify-content:space-between;padding:4px 6px 8px;border-bottom:1px solid var(--line);margin-bottom:6px}
.ddmenu .acts button{border:0;background:none;color:var(--accent);font-size:12.5px;padding:0}
select.sort{font:inherit;color:var(--ink);background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:8px 10px}
.seg2{display:flex;background:var(--s2);border:1px solid var(--line);border-radius:9px;padding:3px;gap:2px}
.seg2 button{border:0;background:none;border-radius:6px;padding:4px 10px;color:var(--ink2);font-size:13px;display:flex;gap:5px;align-items:center}
.seg2 button.on{background:var(--s1);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 14px;min-height:8px}
.chip{display:inline-flex;align-items:center;gap:6px;background:var(--s1);border:1px solid var(--line);border-radius:20px;padding:3px 6px 3px 11px;font-size:12.5px}
.chip button{border:0;background:var(--s2);border-radius:50%;width:18px;height:18px;line-height:16px;padding:0;color:var(--ink2)}
.chips .clear{border:0;background:none;color:var(--accent);font-size:12.5px}
.count{color:var(--ink2);font-size:13px;margin-left:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px}
.dc{text-align:left;background:var(--s1);border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;padding:0}
.dc:hover{border-color:var(--c);transform:translateY(-1px)}
.dc .cov{height:86px;width:100%;background:color-mix(in srgb,var(--c) 16%,var(--s1));display:flex;align-items:flex-end;justify-content:space-between;padding:10px 12px;color:var(--c);position:relative}
.dc .cov .big{position:absolute;right:10px;top:8px;opacity:.35}
.dc .bd{padding:10px 12px 12px;display:flex;flex-direction:column;gap:6px;flex:1;width:100%}
.dc .t{font-weight:650;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.dc .m{display:flex;gap:6px;flex-wrap:wrap;align-items:center;color:var(--ink2);font-size:12px;margin-top:auto}
.dc.faded{opacity:.6}
.group{margin-bottom:18px}.group h3{font:600 13px/1.3 var(--sans);color:var(--ink2);margin:0 0 8px;overflow-wrap:anywhere}
.rows{background:var(--s1);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.row{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 14px;border-top:1px solid var(--line);cursor:pointer;width:100%;text-align:left}
.row:first-child{border-top:0}.row:hover{background:var(--s2)}
.badge-ic{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent);flex:none}
.row .t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row .m{display:flex;gap:8px;align-items:center;color:var(--ink2);font-size:12.5px;flex-wrap:wrap}
.kind{color:var(--ink)}.proj{background:var(--s2);border:1px solid var(--line);border-radius:6px;padding:0 6px}.proj.also{background:none;color:var(--ink2)}
.row .r{text-align:right;color:var(--ink2);font-size:12.5px;white-space:nowrap}
.tag{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;border-radius:6px;padding:1px 7px}
/* A badge never gives way to the title beside it, so its words stay whole; two of them stack on a narrow screen. */
.tag{flex:none;max-width:100%}.tags{flex:none;display:flex;gap:10px}@media(max-width:600px){.tags{flex-direction:column;align-items:flex-start;gap:4px}}
.tag.old{background:var(--s2);color:var(--ink2)}.tag.miss{background:color-mix(in srgb,var(--crit) 14%,transparent);color:var(--crit)}
.tag.gone{background:var(--s2);color:var(--ink3);text-decoration:line-through}
.row.faded .t{color:var(--ink2)}
.tree details{border-left:1px solid var(--line);margin-left:8px;padding-left:12px}
.tree>details{border:1px solid var(--line);border-radius:12px;background:var(--s1);margin:0 0 10px;padding:4px 12px}
.tree summary{cursor:pointer;padding:7px 2px;display:flex;align-items:center;gap:8px;list-style:none}
.tree summary::-webkit-details-marker{display:none}
.tree summary::before{content:"▸";color:var(--ink3);width:12px;transition:transform .15s}
.tree details[open]>summary::before{transform:rotate(90deg)}
.tree summary .n{color:var(--ink3);font-size:12px}
.tree .lvl1{font:650 15px var(--round)}.tree .lvl2{font-weight:600}.tree .lvl2 svg{color:var(--c)}
.tree .leaf{display:flex;gap:10px;align-items:center;padding:5px 6px;border-radius:7px;cursor:pointer;margin-left:22px;border:0;background:none;width:calc(100% - 22px);text-align:left}
.tree .leaf .badge-ic{width:26px;height:26px;border-radius:7px}
.tree .leaf:hover{background:var(--s2)}.tree .leaf .r{margin-left:auto;color:var(--ink3);font-size:12px;white-space:nowrap}
.more{display:block;margin:14px auto 0}
.tree .more{margin:6px 0 6px 28px}
.empty{padding:30px;text-align:center;color:var(--ink2)}
.first{max-width:620px;margin:60px auto;text-align:center;color:var(--ink2)}
.first h2{font-size:20px;color:var(--ink)}.first p{margin:10px 0}
.note{color:var(--ink2);font-size:13px;margin:0 0 12px}
code.cmd{font:12px var(--mono);background:var(--s2);border:1px solid var(--line);border-radius:6px;padding:2px 7px;cursor:copy;white-space:nowrap}
.back{border:0;background:none;color:var(--accent);padding:0;margin-bottom:10px}
.sizebar{height:6px;border-radius:3px;background:var(--serious);margin:5px 0 0 auto;opacity:.75}
/* A row that says something long on the right (why it can go, the command that sorts it) says it underneath on a narrow screen, so the title and badges keep the width. */
@media(max-width:900px){.row.said{grid-template-columns:36px minmax(0,1fr)}.row.said .r{grid-column:2;text-align:left;white-space:normal;min-width:0}.row.said .sizebar{margin-left:0}.row.said code.cmd{display:block}.row.said code.cmd,.note code.cmd{white-space:pre-wrap;overflow-wrap:anywhere}}
.drawer{position:fixed;inset:0 0 0 auto;--drawer-normal:460px;background:var(--s1);border-left:1px solid var(--line);box-shadow:-12px 0 30px rgba(0,0,0,.12);padding:22px 24px;overflow:auto;transform:translateX(105%);visibility:hidden;transition:transform .18s ease-out,visibility .18s;z-index:20}
.drawer.open{transform:none;visibility:visible}
.drawer h2{font-size:19px;margin:10px 0 4px;overflow-wrap:anywhere}.drawer h3{font:650 14px var(--round);margin:22px 0 8px}
.acts2{display:flex;gap:8px}
.versions{display:flex;flex-direction:column;border-left:2px solid var(--line);margin-left:6px;align-items:flex-start}
.versions button{padding:4px 12px;color:var(--accent);border:0;background:none;text-align:left}.versions .me{padding:4px 12px;font-weight:650;position:relative}
.versions .me::before{content:"";position:absolute;left:-6px;top:11px;width:10px;height:10px;border-radius:50%;background:var(--c)}
.hist div{display:grid;grid-template-columns:88px 1fr;gap:10px;padding:5px 0;border-top:1px solid var(--line);font-size:13px}
.hist .d{color:var(--ink2)}.hist span{overflow-wrap:anywhere}.hist small{color:var(--ink3)}
.tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--bg);border-radius:8px;padding:5px 9px;font-size:12.5px;opacity:0;transition:opacity .1s;z-index:30}
.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:7px 14px;border-radius:9px;font-size:13px;opacity:0;transition:opacity .2s;pointer-events:none;z-index:40}
.toast.on{opacity:1}
.head .recon{margin-left:auto}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}.btn:disabled{opacity:.45;cursor:default}
.link{border:0;background:none;color:var(--accent);padding:0}
kbd{font:600 11px var(--mono);border:1px solid var(--line);border-bottom-width:2px;border-radius:5px;padding:0 5px;background:var(--s2);color:var(--ink2)}
.btn.primary kbd{background:transparent;border-color:rgba(255,255,255,.5);color:#fff}
.layer{position:fixed;inset:0;background:rgba(10,14,20,.45);z-index:35;display:grid;place-items:center;padding:20px}
.modal{background:var(--s1);border:1px solid var(--line);border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.3);width:460px;max-width:100%;max-height:100%;overflow:auto;padding:20px 22px;outline:none}
.modal h2{font-size:19px}
.modal.big{width:1080px;height:min(760px,100%);padding:0;display:flex;flex-direction:column;overflow:hidden}
.shead{display:flex;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid var(--line)}.shead h2{margin:0}.shead .btn{margin-left:auto}
.sbody{display:grid;grid-template-columns:270px minmax(0,1fr);flex:1;min-height:0}
.queue{overflow:auto;border-right:1px solid var(--line);padding:6px}
.qf{font:650 12px var(--sans);color:var(--ink3);padding:10px 8px 4px;overflow-wrap:anywhere}
.qi{display:flex;gap:8px;align-items:center;padding:4px 8px;border-radius:7px;cursor:pointer;font-size:13px}
.qi span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.qi:hover{background:var(--s2)}.qi.on{background:color-mix(in srgb,var(--accent) 16%,transparent);font-weight:600}
.pane{overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:10px}
.pane h3{margin:0;font:700 18px var(--round);overflow-wrap:anywhere}.pane h2{margin:0}
.meta{display:flex;gap:10px;color:var(--ink2);font-size:12.5px}.path{font:12px var(--mono);color:var(--ink3);overflow-wrap:anywhere}
.pv{margin:0;background:var(--s2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font:12px/1.5 var(--mono);height:96px;overflow:hidden;white-space:pre-wrap;flex:none}
.pv.img{display:flex;align-items:center;justify-content:center;gap:10px;color:var(--ink3);font:13px var(--sans)}
.kinds{display:flex;flex-direction:column;gap:6px}
.kg{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.kgl{width:118px;font-size:12px;color:var(--ink2);border-left:4px solid var(--c);padding-left:8px;flex:none}
.kb{display:flex;gap:7px;align-items:center;border:1px solid var(--line);background:var(--s1);border-radius:9px;padding:4px 9px;text-align:left}
.kb small{display:none}.kb.on{border-color:var(--c);box-shadow:0 0 0 2px var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}.kb.on small{display:block;font-size:11.5px;color:var(--ink2)}
.cons{background:var(--s2);border-radius:10px;padding:9px 12px;font-size:13px}.warnline{color:var(--warn-text);font-weight:600}
.row2{display:flex;gap:8px;align-items:center}.row2 input:not([type=number]){flex:1;min-width:0}
input:not([type=checkbox]):not([type=radio]),select{font:inherit;color:var(--ink);background:var(--s1);border:1px solid var(--line);border-radius:8px;padding:6px 10px}
.search input:not([type=checkbox]):not([type=radio]){border:0;background:none;padding:9px 0}
input[type=number]{width:80px}
.chk{display:flex;gap:8px;align-items:flex-start;font-size:13px;cursor:pointer}.chk input{margin-top:3px;accent-color:var(--accent)}
.line{font-size:12.5px;color:var(--ink2)}.line code{display:block;margin-top:4px;background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:12px var(--mono);color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
.foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:4px}.pane>.foot{margin-top:auto;position:sticky;bottom:-16px;background:var(--s1);padding:10px 0 0}.hint{margin-right:auto;color:var(--ink3);font-size:12px}
.f{display:flex;flex-direction:column;gap:10px}.f>label:not(.chk){display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--ink2)}
.err{color:var(--crit);font-size:13px}
.done{margin:auto;text-align:center;color:var(--ink2)}.done svg{color:var(--good-text)}
.kbg,.st{display:inline-flex;align-items:center;gap:5px;border-radius:6px;padding:1px 8px;font-size:12px;font-weight:650;line-height:1.6;white-space:nowrap}
.kbg{color:var(--ink);background:color-mix(in srgb,var(--c) 16%,var(--s1));border:1px solid color-mix(in srgb,var(--c) 45%,transparent)}.kbg svg{color:var(--c)}
.st{background:var(--s2);color:var(--ink2)}.st.missing{background:color-mix(in srgb,var(--crit) 14%,transparent);color:var(--crit)}.st.expired{color:var(--warn-text)}.st.closed{color:var(--good-text)}
.kb svg{color:var(--c);flex:none}
.feat,.src{display:inline-flex;align-items:center;gap:5px;border-radius:6px;padding:1px 8px;font-size:12px;font-weight:650;line-height:1.6;white-space:nowrap;color:var(--ink)}
.feat{background:color-mix(in srgb,var(--accent) 9%,var(--s1));border:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}.feat svg{color:var(--accent)}
.feat.none{background:none;border-style:dashed;font-weight:400;color:var(--ink2)}
.src{background:var(--s1);border:1px solid var(--line)}
.dropping{position:fixed;inset:10px;z-index:45;display:grid;place-items:center;pointer-events:none;border:2px dashed var(--accent);border-radius:16px;background:color-mix(in srgb,var(--accent) 12%,var(--bg));opacity:.94;font:700 18px var(--round)}
.drow{border:1px solid var(--line);border-radius:10px;padding:8px 12px 12px;margin:0;display:flex;flex-direction:column;gap:8px;min-width:0}
#df>.foot{position:sticky;bottom:-20px;background:var(--s1);padding:8px 0;margin-bottom:-8px}
.drow legend{font-weight:650;padding:0 4px;overflow-wrap:anywhere}.drow label{display:flex;flex-direction:column;gap:3px;font-size:12.5px;color:var(--ink2);min-width:0}
.drow .two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}.saved{font-size:13px;overflow-wrap:anywhere}.saved svg{color:var(--good-text);vertical-align:-2px}
/* A long name with no break in it wraps inside its box, never past it. */
.tree .leaf,.opt,.chip,.feat,.src,.proj,.kbg,.ov,.pv,.line{overflow-wrap:anywhere;min-width:0}.feat,.src,.kbg{white-space:normal;max-width:100%}
.kindbtn{min-width:0;max-width:100%;text-align:left}.feat svg,.src svg,.kbg svg,.tree .leaf .badge-ic,.opt input{flex:none}
.in{display:block;font-size:12px;color:var(--ink2);overflow-wrap:anywhere}.tree .leaf .in{display:inline}
.inside{list-style:none;margin:0;padding:0;font-size:13px}.inside li{padding:4px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}.inside li:first-child{border-top:0}
.inside a{color:var(--accent);text-decoration:none}.inside li.hit a{font-weight:650}
.drawer{padding:24px 28px 32px;font-size:14px}.drawer .hist,.drawer .sorting{max-width:80ch}
.dtop{display:flex;gap:12px;align-items:flex-start}.drawer h2{margin:0;flex:1;min-width:0;font:700 22px/1.3 var(--round);overflow-wrap:anywhere}
.drawer .iconbtn{border:0;background:none;border-radius:8px;width:28px;height:28px;padding:0;display:grid;place-items:center;flex:none;color:var(--ink2)}
.drawer .iconbtn:hover,.drawer .iconbtn:focus-visible{background:var(--s2);color:var(--ink)}
.dtop .iconbtn{margin-right:-6px}
.inplace{border-radius:6px;cursor:text;box-shadow:0 0 0 1px transparent}.inplace:hover{box-shadow:0 0 0 1px var(--line)}.inplace:focus{outline:2px solid var(--accent);outline-offset:2px;background:var(--s1)}
.inplace[data-ph]:empty::before{content:attr(data-ph);color:var(--ink3)}
.dbadges{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}.dbadges .proj{font-size:12px}
.kindbtn{display:inline-flex;align-items:center;gap:6px;border:0;background:none;padding:0;border-radius:6px}.kindbtn .kbg,.kindbtn .proj{cursor:pointer}#pb{flex-wrap:wrap}
.chev{width:5px;height:5px;border:solid var(--ink2);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin:0 2px 3px 0}
.kmenu{position:fixed;z-index:1;overflow:auto;background:var(--s1);border:1px solid var(--line);border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.15);padding:4px}
.kopt{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;border:0;background:none;border-radius:6px;padding:5px 8px}.kopt:hover,.kopt.on{background:var(--s2)}
.kopt:disabled{cursor:default}.kopt:disabled:hover{background:none}.kopt svg{color:var(--c);flex:none;margin-top:3px}.kopt b{display:block;font-size:13px}.kopt small{display:block;font-size:12px;color:var(--ink2);line-height:1.35}
.confirm{margin:8px 0;font-size:13px}.confirm p{margin:0 0 8px}.kmenu .confirm{padding:0 8px 4px 33px}
.drawer .acts2{margin:16px 0 0;gap:8px}
.drawer .btn{display:inline-flex;align-items:center;justify-content:center;height:34px;padding:0 16px;border-radius:8px;line-height:1}
.btn.sure{border-color:var(--ink);font-weight:600}.btn.danger{border-color:var(--warn-text);color:var(--warn-text)}.confirm code{overflow-wrap:anywhere}#cl.sure{border-color:var(--warn-text);color:var(--warn-text)}
.ov{margin-top:16px;line-height:1.6}.ov p{margin:0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ov table{border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}.ov th{font-weight:600;text-align:left}.ov td,.ov th{padding:0 16px 0 0;line-height:24px}
.pic{display:block;width:100%;max-height:220px;object-fit:contain;background:var(--s2);border:1px solid var(--line);border-radius:8px}.pv.img img{max-width:100%;max-height:74px;object-fit:contain}
.sorting{margin-top:16px}.sorting p{margin:0 0 8px}.picks{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.pick{display:inline-flex;align-items:center;gap:6px;border-radius:8px;padding:5px 11px;font-weight:650;font-size:13px;background:color-mix(in srgb,var(--c) 16%,var(--s1));border:1px solid color-mix(in srgb,var(--c) 45%,transparent)}.pick svg{color:var(--c)}.pick small{font-weight:400;color:var(--ink2)}.pick:hover{border-color:var(--c)}
.facts{display:grid;grid-template-columns:88px minmax(0,1fr);gap:2px 12px;margin:20px 0 0}
.facts dt,.facts dd{margin:0;min-height:28px;line-height:20px;padding:4px 0}.facts dt{color:var(--ink2);font-size:13px}
.facts dd{display:flex;align-items:flex-start;gap:8px;overflow-wrap:anywhere}
.facts dd>span{min-width:0;flex:1}.facts dd svg{vertical-align:-2px;margin-right:6px}.facts dd .iconbtn svg{margin:0}.drawer .facts dd .iconbtn{margin:-4px -6px -4px 0}
.facts .cut{display:block;overflow-wrap:anywhere}
.facts dd.warn{color:var(--warn-text);font-weight:600}.facts dd.bad{color:var(--crit);font-weight:600}
.lbl{font-size:13px;color:var(--ink2);margin:16px 0 8px}
.versions{border:0;margin:0}.versions button,.versions .me{padding:4px 0}.versions .me::before{display:none}
.drawer h3{margin:20px 0 4px;font:600 14px var(--sans)}.hist div{border:0;padding:3px 0;grid-template-columns:88px 1fr;gap:12px}
.fold{margin-top:16px}.fold summary{cursor:pointer;padding:6px 0;font-weight:600}
.toast.act.on{pointer-events:auto;display:flex;gap:12px;align-items:center}.toast button{border:0;background:none;color:inherit;font-weight:700;text-decoration:underline;padding:0}
.cmdbox{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--s1);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:14px}.cmdbox code{font:13px var(--mono);background:var(--s2);border-radius:6px;padding:3px 9px}
.toast{z-index:45}
.layer{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);justify-items:center}
.modal.big{justify-self:center}
.foot{flex-wrap:wrap}
@media (max-width:900px){.sbody{grid-template-columns:190px minmax(0,1fr)}.kgl{width:100%}}
@media (max-width:620px){.sbody{grid-template-columns:minmax(0,1fr)}.queue{display:none}.hint{display:none}}

.dc .cov{align-items:flex-start}
.dc .bd .m.bs{margin-top:0}.dc .bd .m:last-child{margin-top:auto}
.st.del{background:color-mix(in srgb,var(--serious) 16%,transparent);color:var(--serious)}
@media (max-width:900px){.layout{grid-template-columns:minmax(0,1fr)}.rail{position:static;max-height:none}.needs{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const BASE = String.raw`
(function(){
"use strict";
const D=JSON.parse(document.getElementById("data").textContent);
const IC={
  plans: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>',
  work: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 3h6v3H9z"/><path d="M9 11h6M9 15h4"/>',
  records: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9"/><path d="M10 13h4"/>',
  short: '<path d="M7 3h10M7 21h10"/><path d="M8 3c0 6 8 6 8 9s-8 3-8 9"/><path d="M16 3c0 6-8 6-8 9s8 3 8 9"/>',
  tools: '<path d="M15 4a5 5 0 0 0 5 6l-9 9a2.1 2.1 0 0 1-3-3l9-9a5 5 0 0 0-2-3z"/>',
  unsorted: '<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 2h6l1-2h5"/>',
  sort: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  missing: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M9.5 9.5a1.6 1.6 0 1 1 2 1.6V12M11 14.5v.01"/>',
  check: '<path d="M5 12l4 4 10-10"/>',
  docs: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  close:'<path d="M6 6l12 12M18 6 6 18"/>',
  copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/>',
  eyeoff:'<path d="M3 3l18 18"/><path d="M10 6a9 9 0 0 1 11 6 11 11 0 0 1-3 4M6 7a11 11 0 0 0-3 5c2 4 5 6 9 6a9 9 0 0 0 4-1"/>',
  clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  tag:'<path d="M3 12V4h8l10 10-8 8z"/><path d="M7.5 8.5h.01"/>',
  out:'<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v6H4V5h6"/>',
  lock:'<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
};
const ico=(k,s)=>'<svg width="'+s+'" height="'+s+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(Object.hasOwn(IC,k)?IC[k]:IC.docs)+'</svg>';
const $=s=>document.querySelector(s),$$=(s,r)=>(r||document).querySelectorAll(s);
const esc=s=>String(s).replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
const fmt=b=>!b?"":b<1024?b+" B":b<1048576?Math.round(b/1024)+" KB":b<1073741824?Math.round(b/1048576)+" MB":(b/1073741824).toFixed(1)+" GB";
const plural=(n,w)=>n+" "+w+(n===1?"":"s");
const dayNo=d=>Math.floor((d.getTime()-d.getTimezoneOffset()*60000)/864e5),TODAY=dayNo(new Date());
const days=iso=>TODAY-dayNo(new Date(iso));
const ago=iso=>{const n=days(iso);if(n<=0)return "Today";if(n===1)return "Yesterday";if(n<7)return n+" days ago";
 const d=new Date(iso),o={day:"numeric",month:"short"};if(d.getFullYear()!==new Date().getFullYear())o.year="numeric";return d.toLocaleDateString("en-GB",o)};
const clock=iso=>new Date(iso).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"});
const shq=s=>"'"+s.replace(/'/g,"'\\''")+"'";
const color=g=>{const c=D.groups[g].color;return c.startsWith("--")?"var("+c+")":c};
const G=Object.keys(D.groups).filter(g=>D.groups[g].kinds.length),K=D.kinds;
const ITEMS=D.items,byId=new Map(ITEMS.map(i=>[i.id,i])),newer=new Map();
const prNo=i=>i.meta.pr?"#"+i.meta.pr.replace(/^#/,""):"";
for(const i of ITEMS){i.age=Math.max(0,days(i.updatedAt));i.hay=[i.title,i.location,i.kind,i.project,prNo(i)].concat(i.features,i.from||[],Object.values(i.meta)).join("\n").normalize("NFC").toLowerCase();
 if(i.supersedes)newer.set(i.supersedes,i.id)}
const live=ITEMS.filter(i=>i.status==="current"),inbox=ITEMS.filter(i=>i.inbox&&i.status!=="deleted"),dels=ITEMS.filter(i=>i.del),missing=ITEMS.filter(i=>i.missing&&i.status!=="deleted");
/* A filter on a project matches the documents at home there and those also for it. */
const projectsOf=i=>[i.project,...i.also],PROJECTS=[...new Set(ITEMS.flatMap(projectsOf))].sort();
const inProjects=i=>!st.projects.size||projectsOf(i).some(p=>st.projects.has(p));
/* The features of the chosen projects, and every ticked one. */
const FEATURES=()=>[...new Set(ITEMS.filter(inProjects).flatMap(i=>i.features).concat(...st.features))].sort(),SOURCES=ITEMS.some(i=>i.from);
/* A long list shows the ones with the most documents. Ticked ones always show; the order stays by name. */
const FEW=8;
const fewFeatures=(names,count,ticked)=>{const top=names.slice().sort((a,b)=>(count[b]||0)-(count[a]||0)).slice(0,FEW);return names.filter(f=>top.includes(f)||ticked.has(f))};
/* Where documents come from: "" is the workspace, and sorts first. */
const src=i=>i.from||"",srcName=s=>s||"Workspace",FROMS=()=>[...new Set(ITEMS.map(src))].sort();
const total=l=>l.reduce((a,i)=>a+(i.size||0),0);
const STATUS=[["current","Current"],["superseded","Old version"],["expired","Expired"],["deleted","Deleted"],["missing","Missing"]];
const WHEN=[["any","Any time",()=>true],["1","Today",a=>a<1],["7","Last 7 days",a=>a<7],["30","Last 30 days",a=>a<30],["old","Older than 30 days",a=>a>=30]];
const VIEWS=[["cards","Cards","plans"],["list","List","sort"],["tree","Tree","records"]],PAGE=120,VIEW_KEY="sq-documents-view";
const remember=v=>{try{if(v===undefined)return localStorage.getItem(VIEW_KEY);localStorage.setItem(VIEW_KEY,v)}catch(e){return null}};
const st={mode:"browse",projects:new Set(),kinds:new Set(),features:new Set(),off:new Set(),status:new Set(["current"]),when:"any",q:"",sort:"updated",view:"cards",open:new Set(G.slice(0,1)),folds:new Set(),dd:false,shown:PAGE,allF:false};
if(VIEWS.some(v=>v[0]===remember()))st.view=remember();
/** The panel's actions, when this page has them (page-actions.ts); null on the page written to disk. */
let ACT=null;

function toast(t){const e=$("#toast");e.textContent=t;e.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove("on"),1800)}
function copy(text,said){const no=()=>toast("Could not copy; select the text instead");if(!navigator.clipboard)return no();navigator.clipboard.writeText(text).then(()=>toast(said),no)}
/** Re-drawing a control loses keyboard focus; put it back on the same control. */
function keepFocus(draw){const a=document.activeElement,k=a&&a.dataset&&a.dataset.f;draw();if(k){const e=[...$$("[data-f]")].find(x=>x.dataset.f===k);if(e&&e!==document.activeElement)e.focus()}}

function noItems(){
 $("#main").innerHTML='<div class="first"><h2>'+(D.catalog?"No documents yet":"No catalog yet")+'</h2><p>'+(D.catalog?"The last scan found nothing under your projects.":"Nothing has been scanned. This page creates nothing by itself.")+
 '</p><p>See what a scan would find: <code class="cmd">squadrant workspace scan --dry-run</code></p><p>Then fill the catalog: <code class="cmd">squadrant workspace reconcile</code></p></div>'}
if(ITEMS.length)$("#totals").textContent=plural(live.length,"document")+" in "+plural(new Set(live.map(i=>i.project)).size,"project")+", "+(fmt(total(live))||"0 B")+" on disk";
if(D.lastScan){const s=D.lastScan,parts=[["created","new"],["updated","changed"],["moved","moved"],["missing","missing"]].filter(p=>s[p[0]]).map(p=>s[p[0]]+" "+p[1]);
 $("#okic").innerHTML=ico("check",16);$("#recon").textContent="Checked "+ago(s.at).toLowerCase()+" at "+clock(s.at)+", "+(parts.join(", ")||"no changes")}
$("#refresh").onclick=()=>location.reload();

const newKindLine=n=>n+(n===1?" waits":" wait")+" for a new kind";
function needs(){
 const waiting=inbox.filter(i=>i.proposed).length;
 const N=[["sort","sort",inbox.length,"to sort",!inbox.length?"Everything has a kind":waiting?newKindLine(waiting):"No kind yet"],
  ["del","trash",dels.length,"to delete",dels.length?(fmt(total(dels))||"0 B")+" you can free":"Nothing is past its time"],
  ["miss","missing",missing.length,"missing",missing.length?"Gone from where they were":"All where they should be"]];
 $("#needs").innerHTML=N.map(([k,ic,n,l,h])=>'<button class="need '+k+(n?"":" none")+(st.mode===k?" on":"")+'" data-m="'+k+'" data-f="m:'+k+'" aria-pressed="'+(st.mode===k)+'"><span class="ic">'+ico(ic,22)+'</span><span><span class="n">'+n+'</span> <span class="l">'+l+'</span><div class="h">'+h+'</div></span></button>').join("");
 for(const b of $$(".need"))b.onclick=()=>{if(b.dataset.m==="sort"&&ACT)return ACT.openSort();st.mode=st.mode===b.dataset.m?"browse":b.dataset.m;render()}}

const tags=(i,guess)=>(i.status==="superseded"?'<span class="tag old">Old version</span>':"")+(i.status==="expired"?'<span class="tag old">Expired</span>':"")+(i.status==="deleted"?'<span class="tag gone">Deleted</span>':"")+(i.missing&&i.status!=="deleted"?'<span class="tag miss">Missing</span>':"")+(guess&&i.inbox&&i.proposed?'<span class="tag old">Guess: '+esc(i.proposed)+'</span>':"");
const badge=(i,s)=>'<span class="badge-ic">'+ico(D.groups[i.g].icon,s)+'</span>';
const attrs=(i,cls)=>'class="'+cls+(i.status!=="current"?" faded":"")+'" data-id="'+i.id+'" style="--c:'+color(i.g)+'"';
const cap=s=>s.charAt(0).toUpperCase()+s.slice(1);
const kbg=i=>'<span class="kbg" style="--c:'+color(i.g)+'" title="'+esc(K[i.kind]?K[i.kind].describe:"No longer in kinds.yaml")+'">'+ico(D.groups[i.g].icon,13)+esc(i.kind)+'</span>';
const featBadge=f=>'<span class="feat">'+ico("tag",12)+esc(f)+'</span>';
const featBadges=i=>i.features.map(featBadge).join("");
const projBadges=i=>'<span class="proj">'+esc(i.project)+'</span>'+i.also.map(p=>'<span class="proj also" title="Also for '+esc(p)+'">'+esc(p)+'</span>').join("");
/* Where a document is: an outside place by its name, else the workspace. */
const srcBadge=i=>'<span class="src">'+ico(i.from?"out":"docs",12)+esc(i.from||"Workspace")+'</span>';
const fromBadge=i=>i.from?srcBadge(i):"";
/* The documents inside a folder that the search matched, when the folder itself did not. */
const foundIn=i=>i.in&&i.in.length?'<span class="in">Found in '+esc(i.in[0])+(i.in.length>1?" and "+(i.in.length-1)+" more":"")+'</span>':"";
const STATE=[["superseded","clock","Old version",i=>i.status==="superseded"],["expired","eyeoff","Expired",i=>i.status==="expired"],["deleted","trash","Deleted",i=>i.status==="deleted"],["missing","missing","Missing",i=>i.missing&&i.status!=="deleted"],["closed","check","Closed",i=>!!i.closedAt]];
const states=i=>STATE.filter(s=>s[3](i)).map(s=>'<span class="st '+s[0]+'">'+ico(s[1],12)+s[2]+'</span>').join("");
const guessTag=i=>i.inbox&&i.proposed?'<span class="tag old">Guess: '+esc(i.proposed)+'</span>':"";
function rowHtml(i,right){return '<div role="button" tabindex="0" '+attrs(i,right?"row said":"row")+'>'+badge(i,18)+'<div style="min-width:0"><div class="t">'+esc(i.title)+'</div><div class="m">'+kbg(i)+projBadges(i)+featBadges(i)+fromBadge(i)+(i.size?'<span>'+fmt(i.size)+'</span>':"")+states(i)+guessTag(i)+'</div>'+foundIn(i)+'</div><div class="r">'+(right||ago(i.updatedAt))+'</div></div>'}
function cardHtml(i){const badges=kbg(i)+projBadges(i)+featBadges(i)+states(i)+(i.del?'<span class="st del">'+ico("trash",12)+'To delete</span>':"")+guessTag(i);
 return '<button '+attrs(i,"dc")+'><div class="cov"><span class="big">'+ico(D.groups[i.g].icon,46)+'</span>'+(SOURCES?srcBadge(i):"")+'</div><div class="bd"><div class="t">'+esc(i.title)+'</div><div class="m bs">'+badges+'</div>'+foundIn(i)+'<div class="m"><span>'+ago(i.updatedAt)+'</span>'+(i.size?'<span>'+fmt(i.size)+'</span>':"")+'</div></div></button>'}

/** One pass over the items: the matches, and for every filter value how many items it would show. */
function compute(){
 const words=st.q.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean),when=WHEN.find(w=>w[0]===st.when)[2];
 const c={p:{},k:{},f:{},o:{},s:{},w:{}},rows=[],bump=(o,k)=>{o[k]=(o[k]||0)+1};
 for(const i of ITEMS){
  i.in=null;
  if(!words.every(w=>i.hay.includes(w))){
   const hit=more=>{const h=i.hay+"\n"+more.normalize("NFC").toLowerCase();return words.every(w=>h.includes(w))};
   i.in=[...new Set(i.inner.filter(hit).concat(i.folded.filter(f=>hit(f.file+"\n"+f.text)).map(f=>f.file)))];
   if(!i.in.length)continue}
  const ss=i.missing&&i.status!=="deleted"?["missing",i.status]:[i.status];
  const p=inProjects(i),k=!st.kinds.size||st.kinds.has(i.kind),s=ss.some(x=>st.status.has(x)),w=when(i.age),f=!st.features.size||i.features.some(x=>st.features.has(x));
  if(p&&k&&f&&s&&w)bump(c.o,src(i));
  if(st.off.has(src(i)))continue;
  if(k&&f&&s&&w)for(const x of projectsOf(i))bump(c.p,x);if(p&&f&&s&&w)bump(c.k,i.kind);if(p&&k&&f&&w)for(const x of ss)bump(c.s,x);
  if(p&&k&&s&&w)for(const x of i.features)bump(c.f,x);
  if(p&&k&&f&&s){for(const x of WHEN)if(x[2](i.age))bump(c.w,x[0]);if(w)rows.push(i)}}
 const recent=(a,b)=>a.updatedAt<b.updatedAt?1:a.updatedAt>b.updatedAt?-1:0;
 rows.sort(st.sort==="name"?(a,b)=>a.title.localeCompare(b.title):st.sort==="size"?(a,b)=>(b.size||0)-(a.size||0):st.sort==="kind"?(a,b)=>a.kind.localeCompare(b.kind)||recent(a,b):recent);
 return {c,rows}}

function rail(c,rows){
 const n=k=>c.k[k]||0,describe=k=>K[k]?K[k].describe:"No longer in kinds.yaml";
 const groups=G.map(g=>{const f=D.groups[g],sum=f.kinds.reduce((a,k)=>a+n(k),0),on=f.kinds.filter(k=>st.kinds.has(k)).length;
  return '<div class="grp'+(st.open.has(g)?" open":"")+'" style="--c:'+color(g)+'"><label class="opt'+(sum?"":" zero")+'"><button class="caret" data-caret="'+g+'" data-f="c:'+g+'" aria-label="Kinds in '+esc(f.label)+'" aria-expanded="'+st.open.has(g)+'">▸</button><input type="checkbox" data-g="'+g+'" data-f="g:'+g+'"'+(on===f.kinds.length?" checked":"")+(on&&on<f.kinds.length?' data-ind="1"':"")+'><span class="sw"></span>'+esc(f.label)+'<span class="n">'+sum+'</span></label><div class="kids">'+
  f.kinds.map(k=>'<label class="opt'+(n(k)?"":" zero")+'" title="'+esc(describe(k))+'"><input type="checkbox" data-k="'+esc(k)+'" data-f="k:'+esc(k)+'"'+(st.kinds.has(k)?" checked":"")+'>'+esc(k)+'<span class="n">'+n(k)+'</span></label>').join("")+'</div></div>'}).join("");
 const size={};for(const i of rows)size[i.g]=(size[i.g]||0)+(i.size||0);
 const bars=G.map(g=>[g,size[g]||0]).sort((a,b)=>b[1]-a[1]),mx=Math.max(1,bars[0]?bars[0][1]:0);
 const F=FEATURES(),features=!F.length?"":'<div class="facet"><h4>Feature'+(st.features.size?'<button data-clear-f>Clear</button>':"")+'</h4>'+(st.allF?F:fewFeatures(F,c.f,st.features)).map(x=>'<label class="opt'+(c.f[x]?"":" zero")+'"><input type="checkbox" data-ft="'+esc(x)+'" data-f="ft:'+esc(x)+'"'+(st.features.has(x)?" checked":"")+'>'+esc(x)+'<span class="n">'+(c.f[x]||0)+'</span></label>').join("")+(F.length>FEW?'<button class="link" data-all-f data-f="ft-all" aria-expanded="'+st.allF+'">'+(st.allF?"Show fewer":"Show all "+F.length)+'</button>':"")+'</div>';
 const O=FROMS(),from=O.length<2?"":'<div class="facet"><h4>From</h4>'+O.map(x=>'<label class="opt'+(c.o[x]?"":" zero")+'"><input type="checkbox" data-from="'+esc(x)+'" data-f="o:'+esc(x)+'"'+(st.off.has(x)?"":" checked")+'>'+ico(x?"out":"docs",14)+esc(srcName(x))+'<span class="n">'+(c.o[x]||0)+'</span></label>').join("")+'</div>';
 $("#rail").innerHTML=from+'<div class="facet"><h4>Kind'+(st.kinds.size?'<button data-clear>Clear</button>':"")+'</h4>'+groups+'</div>'+features+
 '<div class="facet"><h4>Changed</h4>'+WHEN.map(([v,l])=>'<label class="opt'+(c.w[v]?"":" zero")+'"><input type="radio" name="w" value="'+v+'" data-f="w:'+v+'"'+(st.when===v?" checked":"")+'>'+l+'<span class="n">'+(c.w[v]||0)+'</span></label>').join("")+'</div>'+
 '<div class="facet"><h4>Status</h4>'+STATUS.map(([v,l])=>'<label class="opt'+(c.s[v]?"":" zero")+'"><input type="checkbox" data-s="'+v+'" data-f="s:'+v+'"'+(st.status.has(v)?" checked":"")+'>'+l+'<span class="n">'+(c.s[v]||0)+'</span></label>').join("")+'</div>'+
 '<div class="facet"><h4>Space used</h4><div class="bars">'+bars.map(([g,s])=>'<div class="bar" data-tip="'+esc(D.groups[g].label)+': '+(fmt(s)||"0 B")+'" style="--c:'+color(g)+'"><span class="nm">'+ico(D.groups[g].icon,13)+esc(D.groups[g].label.split(" and ")[0].replace(" output",""))+'</span><span class="track"><span class="fill" style="width:'+(s/mx*100)+'%"></span></span><span class="v">'+(fmt(s)||"0")+'</span></div>').join("")+'</div></div>';
 for(const e of $$("[data-ind]"))e.indeterminate=true;
 for(const b of $$("[data-caret]"))b.onclick=e=>{e.preventDefault();const g=b.dataset.caret;st.open.has(g)?st.open.delete(g):st.open.add(g);b.setAttribute("aria-expanded",st.open.has(g));b.closest(".grp").classList.toggle("open")};
 const toggle=(set,v,on)=>on?set.add(v):set.delete(v);
 for(const e of $$("[data-g]"))e.onchange=()=>{for(const k of D.groups[e.dataset.g].kinds)toggle(st.kinds,k,e.checked);filter()};
 for(const e of $$("[data-k]"))e.onchange=()=>{toggle(st.kinds,e.dataset.k,e.checked);filter()};
 for(const e of $$("[data-s]"))e.onchange=()=>{toggle(st.status,e.dataset.s,e.checked);if(!st.status.size)st.status.add("current");filter()};
 for(const e of $$("input[name=w]"))e.onchange=()=>{st.when=e.value;filter()};
 for(const e of $$("[data-from]"))e.onchange=()=>{toggle(st.off,e.dataset.from,!e.checked);filter()};
 for(const e of $$("[data-all-f]"))e.onclick=()=>{st.allF=!st.allF;filter()};
 for(const e of $$("[data-ft]"))e.onchange=()=>{toggle(st.features,e.dataset.ft,e.checked);filter()};
 for(const e of $$("[data-clear]"))e.onclick=()=>{st.kinds.clear();filter()};
 for(const e of $$("[data-clear-f]"))e.onclick=()=>{st.features.clear();filter()}}

function projects(c){
 $("#ddv").textContent=!st.projects.size?"All":st.projects.size===1?[...st.projects][0]:st.projects.size+" selected";
 $("#ddl").innerHTML=PROJECTS.map(p=>'<label class="opt'+(c.p[p]?"":" zero")+'"><input type="checkbox" data-p="'+esc(p)+'" data-f="p:'+esc(p)+'"'+(st.projects.has(p)?" checked":"")+'>'+esc(p)+'<span class="n">'+(c.p[p]||0)+'</span></label>').join("");
 for(const e of $$("[data-p]"))e.onchange=()=>{e.checked?st.projects.add(e.dataset.p):st.projects.delete(e.dataset.p);filter()}}
const openDd=on=>{st.dd=on;$("#dd").classList.toggle("open",on);$("#ddb").setAttribute("aria-expanded",on)};

function chips(){
 const C=[];for(const p of st.projects)C.push(["Project: "+p,()=>st.projects.delete(p)]);
 for(const g of G){const ks=D.groups[g].kinds,on=ks.filter(k=>st.kinds.has(k));
  if(on.length===ks.length)C.push([D.groups[g].label,()=>ks.forEach(k=>st.kinds.delete(k))]);else for(const k of on)C.push(["Kind: "+k,()=>st.kinds.delete(k)])}
 for(const f of st.features)C.push(["Feature: "+f,()=>st.features.delete(f)]);
 for(const s of st.off)C.push(["Hidden: "+srcName(s),()=>st.off.delete(s)]);
 if(st.when!=="any")C.push([WHEN.find(w=>w[0]===st.when)[1],()=>{st.when="any"}]);
 if(st.status.size!==1||!st.status.has("current"))for(const s of st.status)C.push([STATUS.find(x=>x[0]===s)[1],()=>{st.status.delete(s);if(!st.status.size)st.status.add("current")}]);
 if(st.q)C.push(["“"+st.q+"”",()=>{st.q=$("#q").value=""}]);
 const el=$("#chips");
 el.innerHTML=C.map(([l],n)=>'<span class="chip">'+esc(l)+'<button data-rm="'+n+'" aria-label="Remove filter '+esc(l)+'">×</button></span>').join("")+(C.length?'<button class="clear">Clear all</button>':"")+'<span class="count" role="status"></span>';
 for(const b of $$("[data-rm]",el))b.onclick=()=>{C[b.dataset.rm][1]();filter()};
 const all=$(".clear");if(all)all.onclick=()=>{st.projects.clear();st.kinds.clear();st.features.clear();st.off.clear();st.status=new Set(["current"]);st.when="any";st.q=$("#q").value="";filter()}}

const LEAVES=60;
function treeHtml(rows){
 const by=(l,f)=>{const m=new Map();for(const i of l){const k=f(i);m.has(k)?m.get(k).push(i):m.set(k,[i])}return m};
 return '<div class="tree">'+[...by(rows,i=>i.project)].map(([p,pr])=>'<details open><summary><span class="lvl1">'+esc(p)+'</span><span class="n">'+pr.length+'</span></summary>'+
  [...by(pr,i=>i.g)].sort((a,b)=>G.indexOf(a[0])-G.indexOf(b[0])).map(([g,gr])=>'<details'+(gr.length<=6?" open":"")+' style="--c:'+color(g)+'"><summary class="lvl2">'+ico(D.groups[g].icon,15)+esc(D.groups[g].label)+'<span class="n">'+gr.length+'</span></summary>'+
   [...by(gr,i=>i.kind)].map(([k,kr])=>'<details open><summary>'+esc(k)+'<span class="n">'+kr.length+'</span></summary>'+kr.slice(0,LEAVES).map(i=>'<button '+attrs(i,"leaf")+'>'+badge(i,14)+esc(i.title)+(tags(i)?'<span class="tags">'+tags(i)+'</span>':"")+foundIn(i)+'<span class="r">'+ago(i.updatedAt)+'</span></button>').join("")+
    (kr.length>LEAVES?'<button class="btn more" data-all-p="'+esc(p)+'" data-all-k="'+esc(k)+'">Show all '+kr.length+' as a list</button>':"")+'</details>').join("")+'</details>').join("")+'</details>').join("")+'</div>'}
function results(rows){
 const el=$("#res"),cut=rows.slice(0,st.shown);
 el.innerHTML=!rows.length?'<div class="empty">No documents match. Remove a filter above, or clear them all.</div>':
  st.view==="tree"?treeHtml(rows):(st.view==="cards"?'<div class="grid">'+cut.map(cardHtml).join("")+'</div>':'<div class="rows">'+cut.map(i=>rowHtml(i)).join("")+'</div>')+
  (rows.length>cut.length?'<button class="btn more" id="more">Show '+Math.min(PAGE,rows.length-cut.length)+' more</button>':"");
 const n=v=>v.toLocaleString("en-GB"),paged=st.view!=="tree"&&rows.length>cut.length;
 $("#chips .count").textContent=paged?n(cut.length)+" of "+n(rows.length)+" shown":n(rows.length)+(rows.length===1?" document":" documents");
 bindItems(el);
 const m=$("#more");if(m)m.onclick=()=>{st.shown+=PAGE;results(rows)};
 for(const b of $$("[data-all-k]",el))b.onclick=()=>{st.projects=new Set([b.dataset.allP]);st.kinds=new Set([b.dataset.allK]);setView("list");filter()}}
function bindItems(el){for(const r of $$("[data-id]",el)){r.onclick=e=>{if(!e.target.closest("code.cmd"))openItem(r.dataset.id)};if(r.tagName!=="BUTTON")r.onkeydown=e=>{if(e.target===r&&(e.key==="Enter"||e.key===" ")){e.preventDefault();openItem(r.dataset.id)}}}}
function setView(v){st.view=v;remember(v);for(const b of $$("[data-view]")){b.classList.toggle("on",b.dataset.view===v);b.setAttribute("aria-pressed",b.dataset.view===v)}}

function filter(){st.shown=PAGE;keepFocus(()=>{const {c,rows}=compute();rail(c,rows);projects(c);chips();results(rows)})}
function browse(){
 $("#main").innerHTML='<div class="layout"><aside class="rail" id="rail" aria-label="Filters"></aside><section><div class="tools"><label class="search">'+ico("search",16)+'<input id="q" type="search" aria-label="Search" placeholder="Search titles, paths and notes" value="'+esc(st.q)+'"></label>'+
 '<div class="dd" id="dd"><button class="ddbtn" id="ddb" aria-haspopup="true" aria-expanded="false">Projects: <span class="v" id="ddv"></span><span class="ar">▾</span></button><div class="ddmenu"><div class="acts"><button id="pall">Select all</button><button id="pnone">Clear</button></div><div id="ddl"></div></div></div>'+
 '<select class="sort" id="order" aria-label="Sort">'+[["updated","Recently changed"],["name","Name"],["size","Largest first"],["kind","Kind"]].map(([v,l])=>'<option value="'+v+'"'+(st.sort===v?" selected":"")+'>'+l+'</option>').join("")+'</select>'+
 '<div class="seg2" role="group" aria-label="View">'+VIEWS.map(([v,l,ic])=>'<button data-view="'+v+'">'+ico(ic,14)+l+'</button>').join("")+'</div></div><div class="chips" id="chips"></div><div id="res"></div></section></div>';
 $("#q").oninput=e=>{st.q=e.target.value.trim();filter()};
 $("#ddb").onclick=()=>openDd(!st.dd);
 $("#pall").onclick=()=>{st.projects=new Set(PROJECTS);filter()};
 $("#pnone").onclick=()=>{st.projects.clear();filter()};
 $("#order").onchange=e=>{st.sort=e.target.value;filter()};
 for(const b of $$("[data-view]"))b.onclick=()=>{setView(b.dataset.view);filter()};
 setView(st.view);openDd(false);filter()}

function sub(title,note,body){$("#main").innerHTML='<button class="back" id="bk">Back to all documents</button><h2>'+title+'</h2><p class="note">'+note+'</p>'+body;$("#bk").onclick=()=>{st.mode="browse";render()};bindItems($("#main"))}
const group=(title,rows)=>'<div class="group"><h3>'+title+'</h3><div class="rows">'+rows+'</div></div>';
const rel=p=>p.startsWith(D.root+"/")?p.slice(D.root.length+1):p;
const cmd=(i,k)=>'squadrant workspace add '+shq(i.location)+' --kind '+k;
const LONG=200,FOLDERS=60;
function sortView(){
 const wait=new Map(),dirs=new Map(),put=(m,k,i)=>m.has(k)?m.get(k).push(i):m.set(k,[i]);
 for(const i of inbox)i.proposed?put(wait,i.proposed,i):put(dirs,i.unit==="url"?"Links":rel(i.location.slice(0,i.location.lastIndexOf("/"))),i);
 const F=[...dirs].sort((a,b)=>b[1].length-a[1].length);
 sub("Sort "+plural(inbox.length,"document"),'Nothing changes from this page. Give a whole folder a rule in <code class="cmd">'+esc(D.kindsFile)+'</code> and run <code class="cmd">squadrant workspace scan</code>, or open one document for the command that sorts it.',
  [...wait].map(([k,l])=>{const known=Object.hasOwn(K,k);return group((known?"Ready to sort as ":"Waiting for a new kind: ")+esc(k)+' ('+l.length+')',l.slice(0,LONG).map(i=>rowHtml(i,known?'<code class="cmd">'+esc(cmd(i,k))+'</code>':'add “'+esc(k)+'” to kinds.yaml')).join(""))}).join("")+
  F.slice(0,FOLDERS).map(([d,l])=>group(esc(d)+' ('+l.length+')',l.slice(0,5).map(i=>rowHtml(i)).join("")+(l.length>5?'<div class="empty" style="padding:10px">and '+(l.length-5)+' more in this folder</div>':""))).join("")+
  (F.length>FOLDERS?'<p class="note">and '+(F.length-FOLDERS)+' more folders with fewer documents each</p>':""))}
function delView(){
 const L=[...dels].sort((a,b)=>(b.size||0)-(a.size||0)),max=Math.max(1,L.length?L[0].size||0:0);
 sub(L.length?plural(L.length,"document")+" can go, "+(fmt(total(L))||"0 B"):"Nothing to delete","They passed the time their kind keeps them. Nothing is deleted from this page.",
  L.length?'<div class="rows">'+L.slice(0,LONG).map(i=>rowHtml(i,'<div>'+esc(i.del)+'</div><div class="sizebar" style="width:'+Math.max(4,Math.round((i.size||0)/max*160))+'px"></div>')).join("")+'</div>'+(L.length>LONG?'<p class="note">and '+(L.length-LONG)+' smaller ones</p>':""):"");
 if(!L.length)return;
 const box=document.createElement("div");box.className="cmdbox";
 box.innerHTML='<span>To delete all of these at once, use your terminal. It lists them again and asks first:</span><code>squadrant workspace sweep --apply</code><button class="btn" id="cp">Copy</button>';
 $("#main .note").after(box);box.querySelector("#cp").onclick=()=>copy("squadrant workspace sweep --apply","Copied")}
function missView(){
 sub(missing.length?plural(missing.length,"document")+" missing":"Nothing is missing",'The last scan did not find them where they were, and found no copy elsewhere. If you put them back or moved them since, run <code class="cmd">squadrant workspace scan</code>. Their history stays here either way.',
  missing.length?'<div class="rows">'+missing.slice(0,LONG).map(i=>rowHtml(i)).join("")+'</div>'+(missing.length>LONG?'<p class="note">and '+(missing.length-LONG)+' more</p>':""):"")}

const SAID={created:"Added",updated:"Changed",moved:"Moved",superseded:"Replaced",closed:"Work closed",snapshot:"Copy kept",expired:"Expired",missing:"Missing",found:"Found again",reclassified:"Sorted",deleted:"Deleted"};
function detail(e){const d=e.detail,t=id=>byId.has(id)?byId.get(id).title:id;
 if(d.by_item)return "by "+t(d.by_item);if(d.supersedes)return "replaces "+t(d.supersedes);if(d.restored)return "back from expired";if(d.reason)return d.reason;
 if(d.from!==undefined)return "from "+rel(String(d.from))+" to "+rel(String(d.to));if(d.path)return rel(String(d.path));if(d.bytes)return fmt(d.bytes)+" freed";return ""}
/** What will happen to it: [label, value, tone, icon]. The date is the catalog's own, never worked out here. */
const fullDay=d=>d.toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric"});
function fate(i){
 const r=K[i.kind]?K[i.kind].retention:"keep";
 if(i.status==="deleted")return ["Status","Deleted"];
 if(i.missing)return ["Missing","Not found where it was. Put it back and scan, or mark it replaced.","bad","missing"];
 if(i.inbox)return ["Keeping","Kept until you sort it"];
 if(i.status==="superseded")return ["Keeping","Kept; a newer one replaced it"];
 if(r==="keep"||!i.ends)return ["Keeping","Kept for good"];
 if(r.then==="delete"&&i.mode==="linked")return ["Keeping","Never deleted, it is outside the workspace"];
 const end=new Date(i.ends);
 const on=d=>dayNo(d)>TODAY?fullDay(d)+", in "+plural(dayNo(d)-TODAY,"day"):"At the next daily check",when=on(end);
 if(r.then==="hide"){
  if(i.status!=="expired")return ["Hides",when];
  if(!i.deletes||i.mode==="linked")return ["Hidden","Since "+fullDay(end)];
  const due=new Date(i.deletes),now=dayNo(due)<=TODAY;
  return ["Delete list",now?"On it now":"Hidden; "+on(due),"warn","trash"]}
 return i.status==="expired"?["Delete list","On it now","warn","trash"]:["Delete list",when,"warn","trash"];
}
/** Cut from the left, so the file name is what survives. */
const shortPath=i=>{if(i.unit==="url")return i.location.replace(/^https?:\/\//,"");const p=i.location.split("/").slice(-3);while(p.length>1&&p.join("/").length>40)p.shift();const s=p.join("/");return "…/"+(s.length>40?"…"+s.slice(-39):s)};
/** "Today" and "Yesterday" read as words mid-line; month names keep their capital. */
const when=iso=>ago(iso).replace(/^(Today|Yesterday)/,m=>m.toLowerCase());
const VERB={created:"Added",updated:"Changed",moved:"Moved",superseded:"Replaced",closed:"Work closed",snapshot:"Copy kept",expired:"Time ran out",missing:"Went missing",found:"Found again",reclassified:"Sorted",deleted:"Deleted"};
let back=null;
function openItem(id){
 const i=byId.get(id);if(!i)return;
 const d=$("#drawer"),f=fate(i);
 const gone=i.status==="deleted"||i.missing,edit=!!ACT&&!gone;
 const chain=[];let top=i.id;while(newer.has(top))top=newer.get(top);for(let p=byId.get(top);p;p=byId.get(p.supersedes))chain.push(p);
 const events=(D.events[id]||[]).slice().reverse();
 const copyBtn=(id,what)=>'<button class="iconbtn" id="'+id+'" aria-label="Copy '+what+'" title="Copy '+what+'">'+ico("copy",15)+'</button>';
 const row=(k,v,cls,btn)=>'<dt>'+k+'</dt><dd'+(cls?' class="'+cls+'"':"")+'><span>'+v+'</span>'+(btn||"")+'</dd>';
 const pathWord=i.unit==="url"?"link":"path",date=iso=>cap(when(iso));
 const note=i.meta.note||"";
 const facts=row(f[0],(f[3]?ico(f[3],15):"")+esc(f[1]),f[2])+
  (i.closedAt?row("Closed",date(i.closedAt)):"")+
  row("Changed",date(i.updatedAt))+row("Created",date(i.createdAt))+
  (i.size?row("Size",fmt(i.size)):"")+
  row(cap(pathWord),'<span class="cut" title="'+esc(i.location)+'">'+esc(shortPath(i))+'</span>',"",copyBtn("dpath",pathWord))+
  row("Id",esc(i.id),"",copyBtn("dcopy","id"))+
  (i.meta.pr?row("PR",esc(prNo(i))):"")+
  (i.meta.task?row("Task",esc(i.meta.task)):"")+
  (edit?row("Note",'<span class="inplace" id="en" contenteditable="plaintext-only" role="textbox" aria-label="Note" data-ph="Add a note">'+esc(note)+'</span>'):note?row("Note",esc(note)):"");
 const kind=edit?'<button class="kindbtn" id="kb" aria-expanded="false" aria-controls="km" aria-label="Kind: '+esc(i.kind)+'. Change it">'+kbg(i)+'<span class="chev"></span></button>':kbg(i);
 const sorting=!i.inbox?"":edit?ACT.sortingHtml(i):ACT?"":'<div class="sorting"><p class="lbl">Sort it</p><code class="cmd" style="white-space:normal;display:block">'+esc(cmd(i,"KIND"))+'</code></div>';
 const hist=e=>'<div><span class="d" title="'+esc(new Date(e.at).toLocaleString("en-GB"))+'">'+ago(e.at)+'</span><span><b>'+(VERB[e.type]||esc(e.type))+'</b>'+(detail(e)?", "+esc(detail(e)):"")+' <small>by '+esc(e.by)+'</small></span></div>';
 /* A feature can be set where the project has a list of them; adding a name to that list is kinds.yaml's. */
 const choice=Object.hasOwn(D.features,i.project)&&D.features[i.project].length;
 const feats=edit&&choice?'<button class="kindbtn" id="fb" aria-expanded="false" aria-controls="km" aria-label="Features: '+esc(i.features.join(", ")||"none")+'. Change them">'+(featBadges(i)||'<span class="feat none">'+ico("tag",12)+'Add feature</span>')+'<span class="chev"></span></button>':featBadges(i);
 const at=n=>!i.href?null:ACT?"item/"+i.id+"?file="+encodeURIComponent(n):i.href.replace(/\/$/,"")+"/"+n.split("/").map(encodeURIComponent).join("/");
 const hit=new Set(i.in||[]),names=[...hit,...i.inner.filter(n=>!hit.has(n))],FEW=8;
 const doc=n=>'<li'+(hit.has(n)?' class="hit"':"")+'>'+(at(n)?'<a target="_blank" rel="noopener noreferrer" href="'+esc(at(n))+'">'+esc(n)+'</a>':esc(n))+'</li>';
 const inside=!names.length?"":'<h3>Documents inside</h3><ul class="inside">'+names.slice(0,FEW).map(doc).join("")+'</ul>'+
  (names.length>FEW?'<ul class="inside" id="irest" hidden>'+names.slice(FEW).map(doc).join("")+'</ul><button class="link" id="iall" aria-expanded="false">Show all '+names.length+'</button>':"")+
  (i.innerTotal>i.inner.length?'<p class="lbl">The first '+i.inner.length+' of '+i.innerTotal+' are listed.</p>':"");
 const proj=edit&&[...D.projects,...i.also].some(p=>p!==i.project)?'<button class="kindbtn" id="pb" aria-expanded="false" aria-controls="km" aria-label="Projects: '+esc(projectsOf(i).join(", "))+'. Change them">'+projBadges(i)+'<span class="chev"></span></button>':projBadges(i);
 d.style.setProperty("--c",color(i.g));d.dataset.id=i.id;
 d.innerHTML=drawerEdge(460)+'<div class="dtop"><h2'+(edit?' class="inplace" id="et" contenteditable="plaintext-only" role="textbox" aria-label="Title"':"")+'>'+esc(i.title)+'</h2><button class="iconbtn" id="dx" aria-label="Close" title="Close (Esc)">'+ico("close",18)+'</button></div>'+
 '<div class="dbadges">'+kind+proj+feats+fromBadge(i)+states(i)+'</div>'+
 (edit?'<div id="km" class="kmenu" hidden></div>':"")+
 '<div class="acts2">'+(i.href?'<a class="btn primary" id="op" target="_blank" rel="noopener noreferrer" href="'+esc(i.href)+'">Open</a>':"")+(ACT?ACT.fileButtons(i):"")+'</div>'+
 (ACT?'<div class="ov" hidden></div>':"")+
 sorting+
 inside+
 '<dl class="facts">'+facts+'</dl>'+
 (chain.length>1?'<p class="lbl">Versions, newest first</p><div class="versions">'+chain.map(c=>c===i?'<span class="me">'+esc(c.title)+' (this one)</span>':'<button data-v="'+c.id+'">'+esc(c.title)+(c.status==="superseded"?" (old)":"")+'</button>').join("")+'</div>':"")+
 (events.length?'<h3>History</h3><div class="hist">'+events.slice(0,3).map(hist).join("")+'</div>'+(events.length>3?'<div class="hist" id="hrest" hidden>'+events.slice(3).map(hist).join("")+'</div><button class="link" id="hall" aria-expanded="false">Show all '+events.length+'</button>':""):"")+
 (ACT?ACT.moreHtml(i):"");
 if(!d.classList.contains("open")||!d.contains(document.activeElement))back=document.activeElement;
 d.classList.add("open");d.scrollTop=0;$("#dx").onclick=closeItem;$("#dx").focus();
 const q=s=>d.querySelector(s);
 q("#dpath").onclick=()=>copy(i.location,"Copied");
 q("#dcopy").onclick=()=>copy(i.id,"Copied "+i.id);
 for(const b of $$("[data-v]",d))b.onclick=()=>openItem(b.dataset.v);
 if(q("#iall"))q("#iall").onclick=e=>{const on=q("#irest").hidden;q("#irest").hidden=!on;e.target.textContent=on?"Show fewer":"Show all "+names.length;e.target.setAttribute("aria-expanded",on)};
 if(q("#hall"))q("#hall").onclick=e=>{const on=q("#hrest").hidden;q("#hrest").hidden=!on;e.target.textContent=on?"Show fewer":"Show all "+events.length;e.target.setAttribute("aria-expanded",on)};
 if(ACT)ACT.wireDrawer(i,edit)}
function closeItem(){const d=$("#drawer");if(!d.classList.contains("open"))return;d.classList.remove("open");const a=document.activeElement;if(back&&back.isConnected&&(!a||a===document.body||d.contains(a)))back.focus()}

/* A click outside the drawer closes it: not one that started inside (a selection dragged out), and not one on a
   document, which switches the drawer to it. */
let downPath=null;
document.addEventListener("pointerdown",e=>{downPath=e.composedPath()},true);
document.addEventListener("click",e=>{
 const d=$("#drawer"),keep=x=>x===d||(x.matches&&x.matches("[data-id],#toast,.layer"));
 const from=downPath||e.composedPath();downPath=null;
 if(!from.some(keep)&&!e.composedPath().some(keep))closeItem()});
/* The dashboard's own bar is outside too: it closes an open menu, else the drawer. */
try{if(parent!==window){
 const outer=()=>{const m=$("#km");if(m&&!m.hidden)return m.from.click();if(st.dd&&$("#dd"))return openDd(false);const d=$("#drawer"),a=document.activeElement;if(d.contains(a))a.blur();closeItem()};
 parent.document.addEventListener("click",outer);addEventListener("pagehide",()=>parent.document.removeEventListener("click",outer))}}catch(e){}

document.addEventListener("keydown",e=>{if(e.key==="Escape"){if(st.dd)openDd(false);else closeItem()}});
document.addEventListener("click",e=>{const c=e.target.closest("code.cmd");if(c)copy(c.textContent,"Copied");if(st.dd&&$("#dd")&&!e.composedPath().some(x=>x.id==="dd"))openDd(false)});
const tip=$("#tip");
document.addEventListener("mousemove",e=>{const t=e.target.closest&&e.target.closest("[data-tip]");if(!t){tip.style.opacity=0;return}tip.textContent=t.dataset.tip;tip.style.opacity=1;tip.style.left=Math.min(e.clientX+12,innerWidth-180)+"px";tip.style.top=(e.clientY+14)+"px"});

function render(){
 closeItem();st.dd=false;
 keepFocus(()=>{heads();needs()});
 if(!ITEMS.length&&st.mode!=="settings")return noItems();
 ({browse,sort:sortView,del:delView,miss:missView,settings:settingsView})[st.mode]()}

`;

const BOOT = String.raw`
/** #sort, #del, #miss, #settings or #item/<id>: how Home links in. */
function follow(){const h=location.hash.slice(1),sort=h==="sort"&&ACT;if(sort)st.mode="browse";else if(["sort","del","miss","settings"].includes(h))st.mode=h;render();if(sort)ACT.openSort();if(h.startsWith("item/"))openItem(h.slice(5))}
const kept=ACT&&ACT.restore();
if(D.catalog){addEventListener("hashchange",follow);follow()}else noItems();
if(ACT)ACT.after(kept);
})();
`;

/** The page's script; `actions` is inserted where the page is complete but has not rendered yet. */
export const pageScript = (actions = "") => DRAWER_RESIZE_SCRIPT + BASE + SETTINGS_SCRIPT + actions + BOOT;
export const PAGE_SCRIPT = pageScript();
