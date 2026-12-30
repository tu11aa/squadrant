// The Settings view of the Documents page: kinds, groups, what is new in the defaults, and the rest of kinds.yaml to read.
// The view is part of every page; its dialogs only of the dashboard's, which can change something.

export const SETTINGS_STYLE = `
.seg3{display:flex;background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:2px;gap:2px;align-self:center}
.seg3:empty{display:none}
.seg3 button{border:0;background:none;border-radius:8px;padding:5px 11px;color:var(--ink2);display:flex;gap:6px;align-items:center}
.seg3 button.on{background:var(--s2);color:var(--ink);font-weight:600}
.seg3 .cnt{font:700 11.5px/1 var(--round);background:var(--warn);color:#3a2600;border-radius:10px;padding:3px 7px}
.set{max-width:1160px;display:flex;flex-direction:column;gap:14px}
.sec{background:var(--s1);border:1px solid var(--line);border-radius:16px;padding:16px 18px}
.sec>h2{margin:0 0 2px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}.sec>h2 .r{margin-left:auto;display:flex;gap:8px;font:400 13px var(--sans)}
.sec .hint{margin:0 0 6px;color:var(--ink2);font-size:13px}
.gh{display:flex;gap:10px;align-items:center;margin-top:16px;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,var(--c) 11%,var(--s1))}
.gh svg{color:var(--c);flex:none}.gh b{font:650 14.5px var(--round);overflow-wrap:anywhere}.gh .n{color:var(--ink2);font-size:12.5px}.gh .e{margin-left:auto}
.kr{display:grid;grid-template-columns:minmax(0,1fr) 250px 150px 92px 34px;gap:14px;align-items:center;padding:9px 10px;border-top:1px solid var(--line);font-size:13px}
.gh+.kr{border-top:0}.kr .d{color:var(--ink2);display:block;margin-top:3px;overflow-wrap:anywhere}.kr .kp{color:var(--ink2)}.kr .kp b{color:var(--ink);font-weight:600;display:block}
.kr .n{text-align:right;font-variant-numeric:tabular-nums}.kr .n small{color:var(--ink3);display:block;font-size:11.5px}.kr code,.ro code{font:12px var(--mono);color:var(--ink2);overflow-wrap:anywhere}
.kr.go{cursor:pointer}.kr.go:hover{background:var(--s2);border-radius:10px}
.pen{border:0;background:none;border-radius:8px;width:30px;height:30px;padding:0;display:inline-grid;place-items:center;color:var(--ink2)}.pen:hover{background:var(--s2);color:var(--ink)}
.lk{color:var(--ink3);display:inline-grid;place-items:center;width:30px;height:30px}
.none2{padding:9px 10px;color:var(--ink3);font-size:13px}
.df{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;padding:8px 0;border-top:1px solid var(--line);font-size:13px}.df small{display:block;color:var(--ink2);font-size:12.5px}
.btn.sm{padding:4px 9px;font-size:12.5px;white-space:nowrap}
.ro{border-top:1px solid var(--line);padding:8px 0}.ro summary{cursor:pointer;font-weight:600}.ro summary span{color:var(--ink2);font-weight:400}.ro table{border-collapse:collapse;width:100%;margin-top:6px;font-size:12.5px}.ro td{padding:3px 12px 3px 0;vertical-align:top;overflow-wrap:anywhere}.ro td:first-child{color:var(--ink3);text-align:right;width:44px}
.ro.file{display:flex;gap:10px;align-items:center;padding-bottom:0}.ro.file .btn{margin-left:auto}
.lockbox{border:1px dashed var(--line);border-radius:10px;padding:9px 12px;font-size:12.5px;color:var(--ink2);display:grid;grid-template-columns:120px minmax(0,1fr);gap:4px 10px}.lockbox code{font:12px var(--mono);color:var(--ink)}.lockbox .why{grid-column:1/-1;display:flex;gap:6px;align-items:center}.lockbox svg{flex:none}
.sws{display:flex;gap:8px;flex-wrap:wrap}.swb{width:34px;height:34px;border-radius:10px;border:2px solid transparent;background:color-mix(in srgb,var(--c) 18%,var(--s1));color:var(--c);display:grid;place-items:center;padding:0}.swb.dot{background:var(--c)}.swb.on{border-color:var(--ink)}
.modal.wide{width:560px}.modal.wide .chk,.pane .f .chk{align-items:center}.f .chk input[type=checkbox]{margin:0}.foot .left{margin-right:auto}.f .tag2{color:var(--ink2);font-size:12.5px;margin:0 0 4px}
.err .btn{margin-top:8px;display:block}
@media(max-width:900px){.kr{grid-template-columns:minmax(0,1fr) 34px}.kr>.kp,.kr>.hm,.kr>.n{grid-column:1;text-align:left}.kr .n small{display:inline;margin-left:4px}.kr>.pen,.kr>.lk{grid-column:2;grid-row:1}}
`;

export const SETTINGS_SCRIPT = String.raw`
/* ---------- the Settings view ---------- */
Object.assign(IC,{pen:'<path d="M4 20l4-1 11-11-3-3L5 16z"/>',gear:'<circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',star:'<path d="M12 4l2.4 5 5.6.7-4 3.9 1 5.4-5-2.7-5 2.7 1-5.4-4-3.9 5.6-.7z"/>',chat:'<path d="M4 5h16v11H9l-5 4z"/>',box:'<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>'});
const S=D.settings,uns=k=>k==="unsorted";
const ofKind=k=>ITEMS.filter(i=>i.kind===k&&i.status!=="deleted"),count=k=>ofKind(k).length;
const kindBadge=(k,g)=>'<span class="kbg" style="--c:'+color(g)+'">'+ico(D.groups[g].icon,13)+esc(k)+'</span>';
const home=k=>uns(k)||k==="link"?"":"artifacts/"+K[k].folder+"/";
const diffs=()=>S.behind.reduce((a,d)=>a+d.entries.length,0);
/** [what, when] of a retention, short enough for a column. */
function keptCell(r){
 if(r==="keep")return ["Kept","for good"];
 return [(r.then==="hide"?"Hidden after ":"Delete list after ")+r.fallback_days+" days",
  (r.closed_days?"or "+r.closed_days+" days after its work closes":"without a change")+(r.delete_days?"; delete list at "+r.delete_days:"")]}
function kindRow(k){
 const d=K[k],[a,b]=keptCell(d.retention),n=count(k),fix=uns(k)||!ACT;
 return '<div class="kr'+(fix?"":" go")+'"'+(fix?"":' data-ek="'+esc(k)+'"')+'><div>'+kindBadge(k,d.group)+'<span class="d">'+esc(d.describe)+'</span></div><div class="kp"><b>'+a+'</b>'+b+'</div><div class="hm"><code>'+home(k)+'</code></div><div class="n">'+n.toLocaleString("en-GB")+'<small>document'+(n===1?"":"s")+'</small></div>'+
 (fix?'<span class="lk"'+(uns(k)?' title="Holds the documents nobody has looked at yet, so it stays as it is">'+ico("lock",15):">")+'</span>':'<button class="pen" data-f="ek:'+esc(k)+'" aria-label="Edit '+esc(k)+'" title="Edit">'+ico("pen",15)+'</button>')+'</div>'}
function groupBlock(g){
 const f=D.groups[g],ks=Object.keys(K).filter(k=>K[k].group===g),n=ks.reduce((a,k)=>a+count(k),0);
 return '<div class="gh" style="--c:'+color(g)+'">'+ico(f.icon,17)+'<b>'+esc(f.label)+'</b><span class="n">'+plural(ks.length,"kind")+', '+plural(n,"document")+'</span><span class="e">'+
 (uns(g)?'<span class="lk" title="Always there">'+ico("lock",15)+'</span>':ACT?'<button class="pen" data-eg="'+esc(g)+'" data-f="eg:'+esc(g)+'" aria-label="Edit the group '+esc(f.label)+'" title="Edit the group">'+ico("pen",15)+'</button>':"")+'</span></div>'+
 (ks.length?ks.map(kindRow).join(""):'<div class="none2">No kind is in this group.'+(ACT?" Move one here, or remove the group.":"")+'</div>')}
/** A folded part; it stays open over the reload after a change. */
const fold=(id,title,note,body)=>'<details class="ro" data-fold="'+esc(id)+'"'+(st.folds.has(id)?" open":"")+'><summary>'+esc(title)+' <span>'+esc(note)+'</span></summary>'+body+'</details>';
const table=rows=>'<table>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join("")+'</tr>').join("")+'</table>';
function behindSec(){
 if(!diffs())return "";
 return '<section class="sec"><h2>'+ico("star",17)+'New in the defaults<span class="r">'+(ACT?'<button class="btn sm" data-all data-f="all">Use all '+diffs()+'</button>':"")+'</span></h2><p class="hint">squadrant’s default kinds are not the same as yours. Take over what you like; nothing changes by itself.</p>'+
 S.behind.map((d,n)=>fold(d.label,d.label,d.entries.map(e=>e.name).join(", "),d.entries.map((e,m)=>'<div class="df"><div><b>'+esc(e.name)+'</b><small>'+esc(e.detail)+'</small></div>'+(ACT?'<button class="btn sm" data-use="'+n+"."+m+'">Use default</button>':"")+'</div>').join(""))).join("")+'</section>'}
function restSec(){
 return '<section class="sec"><h2>'+ico("lock",17)+'Only to read here</h2><p class="hint">These decide where documents go, and a slip in them can unsort hundreds. To change them, ask a session to tidy the workspace.</p>'+
 fold("rules","Folder rules",S.rules.length+", the first match wins",table(S.rules.map(r=>[r.hits,'<b>'+esc(r.kind)+'</b>','<code>'+esc(r.match)+'</code>'+(r.unit==="folder"?" whole folder":"")])))+
 fold("features","Features",plural(Object.keys(D.features).length,"project"),table(Object.entries(D.features).map(([p,l])=>["",'<b>'+esc(p)+'</b>',esc(l.join(", "))])))+
 fold("roots","Folders outside the workspace",S.roots.length+"",table(S.roots.map(r=>["",'<b>'+esc(r.kind||"by the rules")+'</b>','<code>'+esc(r.path)+'</code>'])))+
 '<div class="ro file"><code>'+esc(D.kindsFile)+'</code>'+(ACT?'<button class="btn sm" data-reveal>Open in Finder</button>':"")+'</div></section>'}
function settingsView(){
 const m=$("#main");
 m.innerHTML='<div class="set"><section class="sec"><h2>'+ico("records",17)+'Kinds and groups<span class="r">'+(ACT?'<button class="btn sm" data-ng data-f="ng">+ New group</button><button class="btn sm primary" data-nk data-f="nk">+ New kind</button>':"")+'</span></h2><p class="hint">A kind says what a document is and how long it is kept. A group only puts kinds together on this page.</p>'+
  Object.keys(D.groups).map(groupBlock).join("")+'</section>'+behindSec()+restSec()+'</div>';
 for(const d of $$("[data-fold]",m))d.ontoggle=()=>{if(d.open)st.folds.add(d.dataset.fold);else st.folds.delete(d.dataset.fold)};
 if(ACT)ACT.wireSettings(m)}
/** The switch beside the title, and what of the header belongs to the documents only. */
function heads(){
 const set=st.mode==="settings",al=$("#al");
 $("#views").innerHTML=[["browse","Documents","docs"],["settings","Settings","gear"]].map(([v,l,i])=>{const on=(v==="settings")===set;
  return '<button data-v="'+v+'" data-f="v:'+v+'" class="'+(on?"on":"")+'" aria-pressed="'+on+'">'+ico(i,15)+l+(v==="settings"&&diffs()?'<span class="cnt" title="New in the defaults">'+diffs()+'</span>':"")+'</button>'}).join("");
 for(const b of $$("#views button"))b.onclick=()=>{if((b.dataset.v==="settings")===(st.mode==="settings"))return;st.mode=b.dataset.v;render()};
 $("#needs").hidden=set||!ITEMS.length;if(al)al.hidden=set}
`;

export const SETTINGS_ACTIONS = String.raw`
/* ---------- changing kinds and groups ---------- */
const COLORS=[["--f-plans","Blue"],["--f-work","Orange"],["--f-records","Green"],["--f-short","Amber"],["--f-tools","Pink"],["--f-unsorted","Grey"]];
const GICONS=["plans","work","records","short","tools","docs","tag","star","chat","box","clock"];
const UNITS={file:"One file",folder:"One folder","file-or-folder":"A file, or a folder with its pictures"};
/**
 * One change from a dialog. A change that gives documents a delete date comes back with their number, and is sent again
 * only when the operator says yes to that number. done: what to do instead of the reload.
 */
async function save(el,action,input,done){
 const d=dlg,err=el.querySelector("#ke"),go=el.querySelector(".foot .primary,.foot .sure");
 if(d.busy)return;
 d.busy=true;if(go)go.disabled=true;err.textContent="Saving…";
 const r=await post(action,{...input,seen:S.mark});
 d.busy=false;if(go)go.disabled=false;
 if(r.ok){flash=r.message;if(done&&dlg===d){S.mark=r.mark;toast(r.message);return done()}if(dlg===d)closeDialog();return reload()}
 if(dlg!==d||!err.isConnected)return toast(r.message);
 err.textContent=r.message;
 if(!r.deletes)return;
 const b=document.createElement("button");b.type="button";b.className="btn sure";b.id="kyes";b.textContent=r.deletes===1?"Yes, give it a delete date":"Yes, give all "+r.deletes+" a delete date";
 b.onclick=()=>save(el,action,{...input,allowDelete:r.deletes},done);err.appendChild(b);b.focus()}
function wireSettings(m){
 const on=(s,f)=>{for(const b of $$(s,m))b.onclick=e=>{e.stopPropagation();f(b)}};
 on("[data-nk]",()=>openKind(""));on("[data-ng]",()=>editGroup(null));on("[data-eg]",b=>editGroup(b.dataset.eg));
 on("[data-ek]",b=>editKind(b.dataset.ek));on("[data-ek] .pen",b=>editKind(b.closest("[data-ek]").dataset.ek));
 on("[data-use]",b=>{const [n,k]=b.dataset.use.split("."),d=S.behind[n];useDefault(d,d.entries[k])});
 on("[data-all]",useAll);on("[data-reveal]",async()=>{await call("revealKinds",{});flash=null})}

/** What a keeping time does to the documents there are now. k: the kind they have; null for none. */
function effect(k,r){
 const list=k?ofKind(k).filter(i=>i.mode==="managed"&&i.status!=="superseded"&&!i.missing):[],over=list.filter(i=>i.quiet>=r.fallback_days).length;
 const was=k?K[k].retention:"keep",deletes=x=>x!=="keep"&&(x.then==="delete"||!!x.delete_days);
 if(r==="keep")return "<b>Kept for good.</b>"+(was!=="keep"?" Hidden ones come back at the next daily check.":"");
 return (r.then==="hide"?"<b>Hidden from search after "+r.fallback_days+" days</b> without a change; the file stays.":"<b>On the delete list after "+r.fallback_days+" days</b> without a change.")+
  (r.delete_days?" On the delete list at "+r.delete_days+" days.":"")+(deletes(r)?" Nothing is deleted until you run sweep.":"")+
  (over?' <span class="warnline">'+plural(over,"document")+(over===1?" is":" are")+" that old already: "+(r.then==="hide"?"hidden":"on the list")+" at the next daily check.</span>":"")+
  (list.length&&deletes(r)&&!deletes(was)?' <span class="warnline">'+plural(list.length,"document")+(list.length===1?" gets":" get")+" a delete date "+(list.length===1?"it does":"they do")+" not have now.</span>":"")}
/** The line of a kind, as the catalog writes it. */
const kindLine=(name,v)=>{const r=v.retention;return name+": { group: "+v.group+(v.folder?", folder: "+v.folder:"")+(v.unit?", unit: "+v.unit:"")+", describe: "+JSON.stringify(v.describe)+", retention: "+
 (r==="keep"?"keep":"{ "+(r.closed_days?"closed_days: "+r.closed_days+", ":"")+"fallback_days: "+r.fallback_days+", then: "+r.then+(r.delete_days?", delete_days: "+r.delete_days:"")+" }")+" }"};

/** The one form for a kind. k: the kind to change; null for a new one, which the sort dialog asks for too. */
function kindForm(el,k,{preset="",cancel,submit}){
 const old=k?K[k]:{describe:"",group:["outside","records"].find(g=>Object.hasOwn(D.groups,g)),retention:"keep"},r=old.retention==="keep"?{}:old.retention,n=k?count(k):0,named=k&&S.named.includes(k);
 const waiting=v=>ITEMS.filter(i=>i.inbox&&i.proposed===v);
 const num=(id,v,label)=>'<input id="'+id+'" type="number" min="1" value="'+v+'" aria-label="'+label+'">';
 el.innerHTML='<h2>'+(k?"Edit "+esc(k):"New kind")+'</h2><form class="f" id="kf"><label>Name<input id="kn" autocomplete="off" placeholder="dataset" value="'+esc(k||preset)+'"'+(named?" disabled":"")+'></label>'+
 (named?'<p class="tag2">squadrant itself saves documents under this name, so it stays.</p>':"")+'<div class="line" id="kren" hidden></div>'+
 '<label>What it is<input id="kd" autocomplete="off" placeholder="Data files you work from" value="'+esc(old.describe)+'"></label>'+
 '<label>Group<select id="kg">'+(k&&uns(old.group)?'<option value="">Pick a group</option>':"")+Object.keys(D.groups).filter(g=>!uns(g)).map(g=>'<option value="'+esc(g)+'"'+(g===old.group?" selected":"")+'>'+esc(D.groups[g].label)+'</option>').join("")+'</select></label>'+
 '<label>How long to keep<span class="row2"><select id="kr"><option value="keep">Keep for good</option><option value="hide"'+(r.then==="hide"?" selected":"")+'>Hide from search after</option><option value="delete"'+(r.then==="delete"?" selected":"")+'>Put on the delete list after</option></select><span class="row2" id="kdays">'+num("ky",r.fallback_days||90,"Days without a change")+' days</span></span></label>'+
 '<div id="kmore" class="f"><label class="chk"><input type="checkbox" id="kc"'+(r.closed_days?" checked":"")+'><span>Sooner when its work is closed: '+num("kcd",r.closed_days||30,"Days after its work is closed")+' days after</span></label>'+
 '<label class="chk" id="kxl"><input type="checkbox" id="kdl"'+(r.delete_days?" checked":"")+'><span>Later also on the delete list: at '+num("kxd",r.delete_days||180,"Days until the delete list")+' days</span></label></div>'+
 '<div class="cons" id="kcons"></div><p class="sub" id="kwt" hidden></p>'+
 (k?'<div class="lockbox"><span>Its folder</span><code>'+(home(k)?"&lt;project&gt;/"+home(k):"none, it has no file")+'</code><span>One document is</span><span>'+(UNITS[old.unit]||"One file")+'</span><span class="why">'+ico("lock",13)+'Fixed: '+(n?"its "+plural(n,"document")+(n===1?" was":" were")+" filed that way.":"chosen when the kind is made.")+'</span></div>'
  :'<label>Its folder in each project<input id="kfo" autocomplete="off" placeholder="same as the name"></label><label>One document is<select id="ku">'+Object.entries(UNITS).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join("")+'</select></label>')+
 '<div class="line">'+(k?"Its line in kinds.yaml becomes:":"Adds this line to kinds.yaml:")+'<code id="kp"></code></div><div class="err" id="ke" role="alert"></div>'+
 '<div class="foot">'+(k&&!named?'<button type="button" class="btn danger left" id="krm">Remove…</button>':"")+'<button type="button" class="btn" id="kx">Cancel</button><button class="btn primary">'+(k?"Save":"Add kind")+'</button></div></form>';
 const q=s=>el.querySelector(s),days=s=>Math.max(1,Math.round(+q(s).value)||1);
 const value=()=>{
  const then=q("#kr").value,retention=then==="keep"?"keep":{fallback_days:days("#ky"),then},name=q("#kn").value.trim();
  if(retention!=="keep"){if(q("#kc").checked)retention.closed_days=days("#kcd");if(then==="hide"&&q("#kdl").checked)retention.delete_days=days("#kxd")}
  return {name,describe:q("#kd").value.trim(),group:q("#kg").value,retention,...(k?{}:{folder:q("#kfo").value.trim(),unit:q("#ku").value})}};
 const sync=()=>{
  const v=value(),keeps=v.retention==="keep",renamed=k&&v.name&&v.name!==k,w=!k&&v.name?waiting(v.name):[];
  q("#kdays").hidden=q("#kmore").hidden=keeps;q("#kxl").hidden=v.retention.then!=="hide";q("#kcd").disabled=!q("#kc").checked;q("#kxd").disabled=!q("#kdl").checked;
  q("#kcons").innerHTML=effect(k,v.retention);q("#ke").textContent="";
  q("#kp").textContent=kindLine(v.name||"name",k?{...v,folder:K[k].stated.folder||(renamed?K[k].folder:""),unit:K[k].stated.unit}:v);
  q("#kren").hidden=!renamed;if(renamed)q("#kren").textContent="A new name. "+(n?"Its "+plural(n,"document")+" and rules":"Its rules")+" follow; no file moves."+inSkills(k);
  q("#kwt").hidden=!w.length;q("#kwt").innerHTML=plural(w.length,"document")+" waiting for this kind will be sorted as it."+(v.retention.then==="delete"?oldWarn(v.retention.fallback_days,w):"")};
 q("#kf").oninput=sync;sync();
 q("#kf").onsubmit=e=>{e.preventDefault();submit(value())};
 q("#kx").onclick=cancel;if(q("#krm"))q("#krm").onclick=()=>removeKind(k);
 (named?q("#kd"):q("#kn")).focus()}
/** Skills name the default kinds; an agent that asks for one that is gone is told the kinds there are. */
const inSkills=k=>Object.hasOwn(S.defaults,k)?" squadrant’s instructions to agents may still say "+k+".":"";
function dialog(type,wide){dlg={type};const el=modal("");if(wide)el.classList.add("wide");return el}
function openKind(preset){const el=dialog("kind",true);kindForm(el,null,{preset,cancel:closeDialog,submit:v=>save(el,"newKind",v)})}
function editKind(k){const el=dialog("kind",true);kindForm(el,k,{cancel:closeDialog,submit:v=>save(el,"editKind",{...v,was:k})})}
function removeKind(k){
 const n=count(k),rules=S.rules.filter(r=>r.kind===k).length,ask=n||S.roots.some(r=>r.kind===k),el=dialog("kind",true);
 el.innerHTML='<h2>Remove '+esc(k)+'</h2><form class="f" id="rf">'+(ask?'<label>'+(n?"Its "+plural(n,"document")+" become"+(n===1?"s":""):"The outside folder with this kind becomes")+'<select id="rt"><option value="">Pick a kind</option>'+kindNames().filter(x=>x!==k&&x!=="link").map(x=>'<option>'+esc(x)+'</option>').join("")+'</select></label>':'<p class="sub">No document has this kind.</p>')+
 '<div class="cons" id="rc"></div><div class="err" id="ke" role="alert"></div><div class="foot"><button type="button" class="btn" id="kx">Cancel</button><button class="btn sure danger" id="rgo">Remove kind</button></div></form>';
 const q=s=>el.querySelector(s),to=()=>ask?q("#rt").value:"";
 const sync=()=>{const t=to();q("#rgo").disabled=!!ask&&!t;q("#ke").textContent="";
  q("#rc").innerHTML=!ask?"Its line leaves kinds.yaml"+(rules?", with its "+plural(rules,"rule"):"")+". The old file is kept as a backup."+esc(inSkills(k)):
   !t?"No file moves or is deleted.":(n?plural(n,"document")+(n===1?" becomes":" become")+" <b>"+esc(t)+"</b>. ":"")+effect(null,K[t].retention)+" No file moves"+(n?", and new files in <code>"+home(k)+"</code> count as "+esc(t):"")+"."+esc(inSkills(k))+(n?"<br>There is no undo: afterwards nothing tells the two apart.":"")};
 if(ask)q("#rt").onchange=sync;sync();
 q("#kx").onclick=()=>editKind(k);(q("#rt")||q("#kx")).focus();
 q("#rf").onsubmit=e=>{e.preventDefault();save(el,"removeKind",{name:k,to:to()||null})}}

function editGroup(g){
 const f=g?{label:D.groups[g].label,color:D.groups[g].color,icon:D.groups[g].icon}:{label:"",color:"--f-plans",icon:"star"},n=g?Object.keys(K).filter(k=>K[k].group===g).length:0,el=dialog("group");
 el.innerHTML='<h2>'+(g?"Edit group":"New group")+'</h2><form class="f" id="gf"><label>Name<input id="gn" autocomplete="off" placeholder="From customers" value="'+esc(f.label)+'"></label>'+
 '<div><p class="tag2">Colour</p><div class="sws" id="gc"></div></div><div><p class="tag2">Icon</p><div class="sws" id="gi"></div></div><div><p class="tag2">Looks like</p><div id="gp"></div></div>'+
 (n?'<p class="tag2">To remove it, first move its '+plural(n,"kind")+' to another group.</p>':"")+
 '<div class="err" id="ke" role="alert"></div><div class="foot">'+(g&&!n?'<button type="button" class="btn danger left" id="grm">Remove</button>':"")+'<button type="button" class="btn" id="kx">Cancel</button><button class="btn primary">'+(g?"Save":"Add group")+'</button></div></form>';
 const q=s=>el.querySelector(s),css=x=>x.startsWith("--")?"var("+x+")":x;
 const swatch=(at,v,on,label,body)=>'<button type="button" class="swb'+(at==="color"?" dot":"")+(on?" on":"")+'" style="--c:'+css(at==="color"?v:f.color)+'" data-at="'+at+'" data-to="'+esc(v)+'" data-f="'+at+":"+esc(v)+'" aria-label="'+esc(label)+'" title="'+esc(label)+'" aria-pressed="'+on+'">'+body+'</button>';
 const draw=()=>keepFocus(()=>{
  q("#gc").innerHTML=(COLORS.some(c=>c[0]===f.color)?COLORS:[...COLORS,[f.color,f.color]]).map(([v,l])=>swatch("color",v,f.color===v,l,"")).join("");
  q("#gi").innerHTML=(GICONS.includes(f.icon)?GICONS:[...GICONS,f.icon]).map(i=>swatch("icon",i,f.icon===i,"Icon "+i,ico(i,18))).join("");
  q("#gp").innerHTML='<div class="gh" style="margin:0;--c:'+css(f.color)+'">'+ico(f.icon,17)+'<b>'+esc(f.label||"Name")+'</b><span class="n">'+plural(n,"kind")+'</span></div>';
  for(const b of $$("[data-at]",el))b.onclick=()=>{f[b.dataset.at]=b.dataset.to;dlg.typed=true;draw()}});
 q("#gn").oninput=()=>{f.label=q("#gn").value.trim();q("#ke").textContent="";draw()};draw();
 q("#gf").onsubmit=e=>{e.preventDefault();save(el,g?"editGroup":"newGroup",{...f,...(g?{id:g}:{})})};
 q("#kx").onclick=closeDialog;if(q("#grm"))q("#grm").onclick=()=>save(el,"removeGroup",{id:g});
 q("#gn").focus()}

/** The effect of the default keeping time of these kinds on their documents. */
const keptEffects=names=>names.map(k=>'<div class="cons"><b>'+esc(k)+':</b> '+effect(k,S.defaults[k])+'</div>').join("");
function defaultsDialog(title,body,go,input){
 const el=dialog("defaults");
 el.innerHTML='<h2>'+title+'</h2><form class="f" id="df2">'+body+'<div class="err" id="ke" role="alert"></div><div class="foot"><button type="button" class="btn" id="kx">Cancel</button><button class="btn primary">'+go+'</button></div></form>';
 el.querySelector("#kx").onclick=closeDialog;el.querySelector("form").onsubmit=e=>{e.preventDefault();save(el,"useDefault",input)};el.querySelector(".primary").focus();return el}
function useDefault(d,e){
 defaultsDialog("Use the default for "+esc(e.name)+"?",'<div><b>'+esc(d.label)+'</b><p class="sub">'+esc(e.detail)+'</p></div>'+(d.label==="Kept differently"?keptEffects([e.name]):""),"Use default",{label:d.label,name:e.name})}
function useAll(){
 const names=l=>S.behind.filter(d=>d.label===l).flatMap(d=>d.entries.map(e=>e.name));
 defaultsDialog("Use all "+diffs()+" defaults?",S.behind.map(d=>'<div><b>'+esc(d.label)+'</b><p class="sub">'+d.entries.map(e=>esc(e.name)).join(", ")+'</p></div>').join("")+keptEffects(names("Kept differently"))+
 '<p class="sub"><b>No sorted document gets another kind, and no file moves.</b> Groups and keeping times belong to the kind, so they count at once for the documents you have. A new kind starts empty, except for documents that wait for it.</p><p class="sub">Your own kinds and rules stay. A group that ends up empty goes. The old file is kept as a backup.</p>',"Use all",{all:true})}
`;
