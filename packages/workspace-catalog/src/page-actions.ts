// What the panel's Documents page adds to the reading page: the sort, new kind and link dialogs, and the drawer's
// changes. Appended inside page-client.ts's closure; `workspace open` gets none of it. Its requests go to its own panel.

export const ACTIONS_SCRIPT = String.raw`
const KEYS="1234567890qwertyuiop".split("");
const kindNames=()=>Object.keys(K).filter(k=>k!=="unsorted").sort((a,b)=>G.indexOf(K[a].group)-G.indexOf(K[b].group));
const fileOrder=()=>Object.keys(K).filter(k=>k!=="unsorted");
const folderOf=i=>i.unit==="url"?"":rel(i.location.slice(0,i.location.lastIndexOf("/")));
/* What survives the reload after a change: filters, the open document, the confirmation and its Undo. */
const STATE_KEY="sq-documents-state";
let flash=null,undo=null;
async function post(action,input){
 try{return await (await fetch("act",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,input})})).json()}
 catch(e){return {ok:false,message:"The dashboard did not answer. Refresh to see what changed."}}}
async function call(action,input){const r=await post(action,input);toast(r.message);flash=r.ok?r.message:null;return r}
function keep(open){
 try{sessionStorage.setItem(STATE_KEY,JSON.stringify({mode:st.mode,projects:[...st.projects],kinds:[...st.kinds],features:[...st.features],off:[...st.off],status:[...st.status],when:st.when,q:st.q,sort:st.sort,view:st.view,open:[...st.open],shown:st.shown,allF:st.allF,y:scrollY,drawer:open||null,flash,undo}))}catch(e){}}
function reload(open){
 keep(open);
 /* without the #sort or #del that Home linked in with, or it would open again */
 history.replaceState(null,"",location.pathname+location.search);location.reload()}

const layer=document.createElement("div");layer.className="layer";layer.hidden=true;document.body.appendChild(layer);
let dlg=null;
function closeDialog(){const d=dlg,dirty=d&&d.dirty;dlg=null;layer.hidden=true;layer.innerHTML="";if(dirty&&!d.busy)reload()}
/* A click on the backdrop closes a dialog, unless something in it was typed or chosen. */
let downOn=null;
const started=()=>dlg&&((dlg.type==="drop"&&dlg.rows.some(r=>!r.done&&!r.refused))||dlg.typed||dlg.kind||dlg.all||dlg.title||dlg.note||(dlg.sel&&dlg.sel.size));
layer.addEventListener("pointerdown",e=>{downOn=e.target});
layer.addEventListener("input",e=>{if(dlg&&e.target.closest("form"))dlg.typed=true});
layer.addEventListener("click",e=>{if(e.target===layer&&downOn===layer&&!started())closeDialog()});

/* ---------- consequence of a kind, in plain words ---------- */
function consequence(kind,list){
 const r=K[kind].retention,linked=list.filter(i=>i.mode==="linked").length;
 if(r==="keep")return "<b>Kept.</b> It stays for good.";
 if(r.then==="hide")return "<b>Hidden after "+r.fallback_days+" days</b> without a change"+(r.closed_days?", or "+r.closed_days+" days after its work closes":"")+". "+(r.delete_days?"On the delete list at "+r.delete_days+" days. Nothing is deleted until you run sweep."+oldWarn(r.delete_days,list)+(linked?" Files outside the workspace are never deleted.":""):"The file stays on disk.");
 return "<b>On the delete list after "+r.fallback_days+" days</b> without a change"+(r.closed_days?", or "+r.closed_days+" days after its work closes":"")+". Nothing is deleted until you run sweep."+oldWarn(r.fallback_days,list)+(linked?" Files outside the workspace are never deleted.":"");
}
/** Retention counts from the last change, so old files are due as soon as they get a delete kind. */
function oldWarn(days,list){
 const over=list.filter(i=>i.quiet>days).length;
 return over?' <span class="warnline">'+(list.length===1?"This one is already "+list[0].quiet+" days old":over+" of "+list.length+" are already older than that")+': on the list at the next daily check.</span>':"";
}

/* ---------- kind form (header button and inside the sort dialog) ---------- */
function kindForm(el,done,cancel,preset){
 const waiting=n=>ITEMS.filter(i=>i.inbox&&i.proposed===n);
 el.innerHTML='<h2>New kind</h2><form class="f" id="kf">'+
 '<label>Name<input id="kn" autocomplete="off" placeholder="dataset" value="'+esc(preset||"")+'"></label>'+
 '<label>What it is<input id="kd" autocomplete="off" placeholder="Data files you work from"></label>'+
 '<label>Group<select id="kg">'+G.concat(Object.keys(D.groups).filter(g=>!G.includes(g))).filter(g=>g!=="unsorted").map(g=>'<option value="'+g+'"'+(g==="records"||g==="outside"?" selected":"")+'>'+esc(D.groups[g].label)+'</option>').join("")+'</select></label>'+
 '<label>How long to keep<span class="row2"><select id="kr"><option value="keep">Keep for good</option><option value="hide">Hide from search after</option><option value="delete">Put on the delete list after</option></select><input id="ky" type="number" min="1" value="30" hidden><span id="kyl" hidden>days</span></span></label>'+
 '<p class="sub" id="kwt" hidden></p>'+
 '<div class="line">Adds this line to kinds.yaml:<code id="kp"></code></div>'+
 '<div class="err" id="ke" role="alert"></div><div class="foot"><button type="button" class="btn" id="kx">Cancel</button><button class="btn primary">Add kind</button></div></form>';
 const q=s=>el.querySelector(s);
 const value=()=>({name:q("#kn").value.trim(),describe:q("#kd").value.trim(),group:q("#kg").value,retention:q("#kr").value==="keep"?"keep":{fallback_days:Math.max(1,+q("#ky").value||1),then:q("#kr").value}});
 const sync=()=>{const v=value();q("#ky").hidden=q("#kyl").hidden=v.retention==="keep";q("#kp").textContent=yamlKind(v.name||"name",v);const w=v.name?waiting(v.name):[];q("#kwt").hidden=!w.length;q("#kwt").innerHTML=plural(w.length,"document")+" waiting for this kind will be sorted as it."+(v.retention.then==="delete"?oldWarn(v.retention.fallback_days,w):"")};
 el.querySelector("#kf").oninput=sync;sync();
 let busy=false;
 q("#kf").onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;const v=value(),r=await call("newKind",v);busy=false;if(!r.ok){q("#ke").textContent=r.message;return}
  K[v.name]={describe:v.describe,retention:v.retention,group:v.group};D.groups[v.group].kinds.push(v.name);if(!G.includes(v.group))G.push(v.group);
  for(const i of ITEMS.filter(i=>i.inbox&&i.proposed===v.name)){i.inbox=false;i.kind=v.name;i.g=v.group}
  done(v.name)};
 q("#kx").onclick=cancel;q("#kn").focus();
}
function modal(html){layer.innerHTML='<div class="modal" role="dialog" aria-modal="true">'+html+'</div>';layer.hidden=false;return layer.firstChild}
function openKind(preset){dlg={type:"kind"};kindForm(modal(""),()=>{closeDialog();reload()},closeDialog,typeof preset==="string"?preset:"")}

/* ---------- add link ---------- */
function openLink(){
 dlg={type:"link"};
 const el=modal('<h2>Add link</h2><form class="f" id="lf"><label>URL<input id="lu" placeholder="https://" autocomplete="off"></label><label>Project<select id="lp"><option value="">Pick one</option>'+D.projects.map(p=>'<option>'+esc(p)+'</option>').join("")+'</select></label>'+
  '<label>Title<input id="lt" autocomplete="off" placeholder="Shown instead of the address"></label><label>Note<input id="ln" autocomplete="off"></label><p class="sub">Only the address is saved. Nothing is downloaded.</p><div class="err" id="le" role="alert"></div><div class="foot"><button type="button" class="btn" id="lx">Cancel</button><button class="btn primary">Save link</button></div></form>');
 const q=s=>el.querySelector(s);
 let busy=false;
 q("#lf").onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;const r=await call("addLink",{url:q("#lu").value.trim(),project:q("#lp").value,title:q("#lt").value.trim(),note:q("#ln").value.trim()});busy=false;if(!r.ok){q("#le").textContent=r.message;return}closeDialog();reload()};
 q("#lx").onclick=closeDialog;q("#lu").focus();
}

/* ---------- filing dropped files ---------- */
const dropKinds=()=>kindNames().filter(k=>k!=="link");
const featureList=p=>Object.hasOwn(D.features,p)?D.features[p]:[];
/** The feature a file name starts with, as the catalog reads it. */
const featureIn=(p,name)=>{const n=name.replace(/^\d{4}-\d{2}-\d{2}[-_ ]*/,"").toLowerCase();return featureList(p).filter(f=>n.startsWith(f)&&!/^[\p{L}\p{N}]/u.test(n.slice(f.length))).sort((a,b)=>b.length-a.length)[0]||""};
const EXT_KIND={md:"report",html:"research"};
/* A kind the name says, else by its type, else a source: what came from outside. */
const guessKind=name=>{const low=name.toLowerCase(),named=dropKinds().find(k=>new RegExp("(^|[^a-z])"+k+"s?([^a-z]|$)").test(low));return [named,EXT_KIND[low.split(".").pop()],"source"].find(k=>k&&dropKinds().includes(k))||dropKinds()[0]};
/* The project being looked at, else one the name says, else the one worked on last. */
function guessProject(name){
 const low=name.toLowerCase(),shown=[...st.projects].filter(p=>D.projects.includes(p));
 if(shown.length===1)return shown[0];
 const last=ITEMS.filter(i=>!i.from&&D.projects.includes(i.project)).sort((a,b)=>a.updatedAt<b.updatedAt?1:-1)[0];
 const featured=D.projects.map(p=>[p,featureIn(p,name).length]).sort((a,b)=>b[1]-a[1])[0];
 return D.projects.find(p=>low.includes(p))||(featured&&featured[1]?featured[0]:last?last.project:D.projects[0])}
const encode=file=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(",")[1]||"");r.onerror=no;r.readAsDataURL(file)});
function openDrop(files){
 dlg={type:"drop",busy:false,dirty:false,rows:files.map(f=>{const project=guessProject(f.file.name);
  return {file:f.file,project,kind:guessKind(f.file.name),feature:featureIn(project,f.file.name),title:f.file.name.replace(/\.[^.]+$/,"")||f.file.name,done:null,undone:false,
   refused:f.folder?"A folder cannot be filed from here. Drop the files in it.":f.file.size>D.maxFile?"Over the limit of "+fmt(D.maxFile)+".":"",error:""}})};
 modal("");drawDrop()}
function drawDrop(){
 const el=layer.firstChild,d=dlg,left=d.rows.filter(r=>!r.done&&!r.refused);
 const options=(list,at,first)=>(first?'<option value="">'+first+'</option>':"")+list.map(x=>'<option value="'+esc(x)+'"'+(x===at?" selected":"")+'>'+esc(x)+'</option>').join("");
 el.innerHTML='<h2>'+(d.rows.length===1?"File a document":"File "+d.rows.length+" documents")+'</h2><form class="f" id="df"><p class="sub">A copy goes into the workspace. The original stays where it is.</p>'+
  d.rows.map((r,n)=>'<fieldset class="drow" data-n="'+n+'"><legend>'+esc(r.file.name)+'</legend>'+
   (r.refused?'<div class="err">'+esc(r.refused)+'</div>':
    r.done?'<div class="'+(r.undone?"sub":"saved")+'">'+(r.undone?"Taken back. It is not in the workspace.":ico("check",14)+" "+esc(r.done.message)+' <button type="button" class="link" data-undo>Undo</button>')+'</div>'+(r.error?'<div class="err" role="alert">'+esc(r.error)+'</div>':""):
    '<div class="two"><label>Kind<select data-v="kind">'+options(dropKinds(),r.kind)+'</select></label><label>Project<select data-v="project">'+options(D.projects,r.project)+'</select></label></div>'+
    (featureList(r.project).length?'<label>Feature<select data-v="feature">'+options(featureList(r.project),r.feature,"No feature")+'</select></label>':"")+
    '<label>Title<input data-v="title" autocomplete="off" value="'+esc(r.title)+'"></label>'+
    '<div class="line">'+consequence(r.kind,[{mode:"managed",quiet:0}])+'</div>'+
    (r.error?'<div class="err" role="alert">Not saved: '+esc(r.error)+'</div>':""))+
  '</fieldset>').join("")+
  '<div class="foot"><button type="button" class="btn" id="fx">'+(left.length?"Cancel":"Close")+'</button>'+(left.length?'<button class="btn primary"'+(d.busy?" disabled":"")+'>'+(left.length===1?"Save":"Save "+left.length+" files")+'</button>':"")+'</div></form>';
 const q=s=>el.querySelector(s);
 q("#fx").onclick=closeDialog;
 for(const s of el.querySelectorAll("[data-v]")){const r=d.rows[s.closest(".drow").dataset.n],k=s.dataset.v;
  if(s.tagName==="INPUT")s.oninput=()=>{r.title=s.value};
  else s.onchange=()=>{r[k]=s.value;if(k==="project")r.feature=featureIn(r.project,r.file.name);drawDrop();const at=el.querySelector('[data-n="'+d.rows.indexOf(r)+'"] [data-v="'+k+'"]');if(at)at.focus()}}
 for(const b of el.querySelectorAll("[data-undo]"))b.onclick=async()=>{const r=d.rows[b.closest(".drow").dataset.n],res=await call("unfile",{id:r.done.id});r.undone=res.ok;r.error=res.ok?"":res.message;d.dirty=true;if(dlg===d)drawDrop();else reload()};
 /* One request a file, so one that is refused does not take the others with it. */
 q("#df").onsubmit=async e=>{e.preventDefault();if(d.busy)return;d.busy=true;drawDrop();
  for(const r of left){
   let res;try{res=await call("file",{name:r.file.name,data:await encode(r.file),kind:r.kind,project:r.project,feature:r.feature,title:r.title.trim()})}catch(x){res={ok:false,message:"The file could not be read."}}
   if(res.ok){r.done=res;r.error="";d.dirty=true}else r.error=res.message;
   if(dlg!==d)break;drawDrop()}
  d.busy=false;d.typed=false;if(dlg===d)drawDrop();else if(d.dirty)reload()};
 if(!el.contains(document.activeElement)){el.tabIndex=-1;el.focus()}}
/* A file dragged in from outside; a picture dragged within the page is not one. */
const dropHint=document.createElement("div");dropHint.className="dropping";dropHint.textContent="Drop to file a copy in the workspace";dropHint.hidden=true;document.body.appendChild(dropHint);
let own=false;
document.addEventListener("dragstart",()=>{own=true});
document.addEventListener("dragend",()=>{own=false});
const outside=e=>!own&&e.dataTransfer&&[...e.dataTransfer.types].includes("Files");
document.addEventListener("dragover",e=>{if(!outside(e))return;e.preventDefault();e.dataTransfer.dropEffect="copy";dropHint.hidden=false});
document.addEventListener("dragleave",e=>{if(!e.relatedTarget)dropHint.hidden=true});
document.addEventListener("drop",e=>{if(!outside(e))return;e.preventDefault();dropHint.hidden=true;
 const files=[...e.dataTransfer.items].filter(x=>x.kind==="file").map(x=>({folder:!!(x.webkitGetAsEntry()||{}).isDirectory,file:x.getAsFile()})).filter(x=>x.file);
 if(!files.length)return;
 if(dlg){toast("Close this dialog first");return}
 if(!D.projects.length){toast("No catalog yet, so there is nowhere to file it");return}
 closeItem();openDrop(files)});

/* ---------- sort dialog ---------- */
function openSort(id){
 const queue=ITEMS.filter(i=>i.inbox&&i.status!=="deleted").sort((a,b)=>(a.project+folderOf(a)).localeCompare(b.project+folderOf(b))||a.title.localeCompare(b.title,undefined,{numeric:true}));
 if(!queue.length){toast("Nothing left to sort");return}
 dlg={type:"sort",queue,cur:Math.max(0,queue.findIndex(i=>i.id===id)),sel:new Set(),kind:null,all:false,title:"",note:"",sorted:0,skipped:0,dirty:false,form:false};
 modal("").classList.add("big");drawSort();
}
const cur=()=>dlg.queue[dlg.cur];
const inFolder=()=>dlg.queue.filter(i=>folderOf(i)===folderOf(cur())&&i.unit===cur().unit);
const targets=()=>dlg.all?inFolder():dlg.sel.size?dlg.queue.filter(i=>dlg.sel.has(i.id)):[cur()];
const guess=()=>{const g=cur().proposed;return g&&K[g]&&g!=="unsorted"?g:null};
/** "folder/*" for the files directly in the folder; the catalog says when a folder can have no such rule. */
const rulePattern=()=>cur().rule;
/* A glance at a file: asked for once, filled in when it arrives. */
const seen=new Map();
function loadPreview(id){
 if(!seen.has(id))seen.set(id,fetch("preview/"+encodeURIComponent(id)).then(r=>r.ok?r.json():{}).catch(()=>({})));
 return seen.get(id)}
const picture=i=>'<img class="pic" src="item/'+i.id+'" alt="Picture of '+esc(i.title)+'">';
function paneHtml(i,p){
 if(p.files)return '<pre class="pv">'+esc(p.files.join("\n")+(p.total>p.files.length?"\nand "+(p.total-p.files.length)+" more":""))+'</pre>';
 if(p.image)return '<div class="pv img">'+picture(i)+'</div>';
 return '<pre class="pv">'+(p.head?esc(p.head):"No preview for this type. Use Open.")+'</pre>'}
function preview(i){
 loadPreview(i.id).then(p=>{const at=layer.querySelector('[data-pv="'+i.id+'"]');if(at)at.innerHTML=paneHtml(i,p)});
 return '<div class="pvw" data-pv="'+i.id+'"><pre class="pv"></pre></div>'}
function drawSort(){
 if(dlg.form)return;
 const el=layer.firstChild;
 if(!dlg.queue.length){el.innerHTML='<div class="done">'+ico("check",40)+'<h2>Nothing left to sort</h2><p>'+dlg.sorted+' sorted, '+dlg.skipped+' skipped.</p><button class="btn primary" id="sx">Close</button></div>';el.querySelector("#sx").onclick=closeDialog;el.querySelector("#sx").focus();return}
 dlg.cur=Math.min(dlg.cur,dlg.queue.length-1);
 const i=cur(),list=targets(),one=list.length===1,kind=dlg.kind||guess(),pat=rulePattern();
 let last=null,rows="";
 dlg.queue.forEach((x,n)=>{const f=folderOf(x)||"Links";if(f!==last){last=f;rows+='<div class="qf">'+esc(f)+'</div>'}
  rows+='<div class="qi'+(n===dlg.cur?" on":"")+'" data-n="'+n+'"><input type="checkbox" tabindex="-1" data-x="'+x.id+'" aria-label="Select '+esc(x.title)+'"'+(list.includes(x)&&(dlg.all||dlg.sel.size)?" checked":"")+'><span>'+esc(x.title)+'</span></div>'});
 el.innerHTML='<div class="shead"><h2>Sort</h2><span class="sub">'+dlg.queue.length+' left'+(dlg.sorted?", "+dlg.sorted+" sorted":"")+'</span><button class="btn" id="sx">Close <kbd>Esc</kbd></button></div>'+
 '<div class="sbody"><div class="queue">'+rows+'</div><div class="pane">'+
 '<h3>'+(one?esc(i.title):list.length+" documents")+'</h3>'+
 (one?'<div class="meta"><span class="proj">'+esc(i.project)+'</span><span>'+(fmt(i.size)||"")+'</span><span>changed '+ago(i.updatedAt).toLowerCase()+'</span></div><div class="path">'+esc(i.location)+'</div>'+preview(i)
   :'<div class="meta">'+plural(new Set(list.map(x=>folderOf(x))).size,"folder")+', '+fmt(total(list))+'</div><pre class="pv">'+esc(list.slice(0,8).map(x=>x.title).join("\n")+(list.length>8?"\nand "+(list.length-8)+" more":""))+'</pre>')+
 (i.proposed&&one?'<div class="sub">Guessed: <b>'+esc(i.proposed)+'</b>'+(K[i.proposed]?"":' — no such kind yet. <button class="link" id="mk">Add it</button>')+'</div>':"")+
 '<div class="kinds">'+G.filter(g=>g!=="unsorted").map(g=>'<div class="kg" style="--c:'+color(g)+'"><span class="kgl">'+esc(D.groups[g].label)+'</span>'+kindNames().filter(k=>K[k].group===g).map(k=>'<button class="kb'+(k===kind?" on":"")+'" data-k="'+k+'" title="'+esc(K[k].describe)+'"><kbd>'+(KEYS[fileOrder().indexOf(k)]||"")+'</kbd>'+ico(D.groups[g].icon,13)+'<span><b>'+esc(k)+'</b><small>'+esc(K[k].describe)+'</small></span></button>').join("")+'</div>').join("")+
 '<button class="link" id="nk">+ New kind <kbd>n</kbd></button></div>'+
 '<div class="cons">'+(kind?consequence(kind,list):"Pick a kind to see what happens to "+(one?"this document":"these documents")+".")+'</div>'+
 (one?'<div class="row2"><input id="st" placeholder="Title (optional)" value="'+esc(dlg.title)+'"><input id="sn" placeholder="Note (optional)" value="'+esc(dlg.note)+'"></div>':"")+
 (inFolder().length>1||pat?'<label class="chk"><input type="checkbox" id="sa"'+(dlg.all?" checked":"")+'><span>Do the same for everything directly in <b>'+esc(folderOf(i))+'</b> ('+inFolder().length+' here'+(pat?", and new files later":"")+'; not subfolders) <kbd>a</kbd></span></label>':"")+
 (dlg.all&&pat&&kind?'<div class="line">Adds this rule to kinds.yaml:<code>'+esc("- { kind: "+kind+", match: "+JSON.stringify(pat)+" }")+'</code></div>':"")+
 '<div class="foot"><span class="hint"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>x</kbd> select <kbd>1</kbd>… kind</span><button class="btn" id="sk">Skip <kbd>s</kbd></button><button class="btn primary" id="sv"'+(kind?"":" disabled")+'>Save and next <kbd>↵</kbd></button></div>'+
 '</div></div>';
 const q=s=>el.querySelector(s);
 q("#sx").onclick=closeDialog;q("#sk").onclick=skip;q("#sv").onclick=saveSort;q("#nk").onclick=()=>newKindInSort("");
 if(q("#mk"))q("#mk").onclick=()=>newKindInSort(i.proposed);
 if(q("#st")){q("#st").oninput=e=>dlg.title=e.target.value;q("#sn").oninput=e=>dlg.note=e.target.value}
 if(q("#sa"))q("#sa").onchange=e=>{dlg.all=e.target.checked;drawSort()};
 for(const b of el.querySelectorAll(".kb"))b.onclick=()=>{dlg.kind=b.dataset.k;drawSort()};
 for(const r of el.querySelectorAll(".qi"))r.onclick=e=>{const x=e.target.dataset.x;if(x){tick(x,e.shiftKey,+r.dataset.n)}else{move(+r.dataset.n)}};
 const on=q(".qi.on");if(on)on.scrollIntoView({block:"nearest"});
 if(!el.contains(document.activeElement)){el.tabIndex=-1;el.focus()}
}
function newKindInSort(preset){dlg.form=true;dlg.typed=false;const pane=layer.querySelector(".pane");const d=dlg;
 kindForm(pane,name=>{d.form=false;d.dirty=true;d.queue=d.queue.filter(i=>i.inbox);d.kind=d.queue.length&&d.queue[Math.min(d.cur,d.queue.length-1)].inbox?name:null;d.sel.clear();d.all=false;drawSort()},()=>{d.form=false;drawSort()},preset)}
function move(n){dlg.cur=Math.max(0,Math.min(dlg.queue.length-1,n));dlg.kind=null;dlg.all=false;dlg.title=dlg.note="";drawSort()}
function tick(id,range,n){
 const v=!dlg.sel.has(id);
 const ids=range&&dlg.anchor!==undefined?dlg.queue.slice(Math.min(dlg.anchor,n),Math.max(dlg.anchor,n)+1).map(i=>i.id):[id];
 for(const x of ids)v?dlg.sel.add(x):dlg.sel.delete(x);
 dlg.anchor=n;dlg.all=false;drawSort()}
function skip(){dlg.skipped++;dlg.sel.clear();if(dlg.cur>=dlg.queue.length-1)toast("That was the last one");move(dlg.cur+1)}
async function saveSort(){
 const kind=dlg.kind||guess();if(!kind)return;
 const d=dlg;if(d.busy)return;d.busy=true;
 const list=targets(),r=await call("sort",{ids:list.map(i=>i.id),kind,title:d.title.trim(),note:d.note.trim(),rule:d.all&&!!rulePattern()});
 d.busy=false;if(!r.ok)return;
 if(dlg!==d){reload();return}
 const gone=new Set(list.map(i=>i.id)),before=dlg.queue.slice(0,dlg.cur).filter(i=>!gone.has(i.id)).length;
 dlg.queue=dlg.queue.filter(i=>!gone.has(i.id));dlg.cur=before;dlg.sorted+=list.length;dlg.sel.clear();dlg.kind=null;dlg.all=false;dlg.title=dlg.note="";dlg.dirty=true;dlg.anchor=undefined;
 drawSort();
}

document.addEventListener("keydown",e=>{
 if(!dlg)return;
 if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();if(dlg.form){dlg.form=false;drawSort()}else closeDialog();return}
 if(dlg.type!=="sort"||dlg.form||e.metaKey||e.ctrlKey||e.altKey)return;
 const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)&&e.target.type!=="checkbox";
 if(e.key==="Enter"){if(e.target.tagName==="BUTTON"&&!e.target.classList.contains("kb"))return;e.preventDefault();saveSort();return}
 if(typing||!dlg.queue.length)return;
 const k=e.key.toLowerCase(),n=KEYS.indexOf(k);
 if(k==="arrowdown"||k==="j")move(dlg.cur+1);
 else if(k==="arrowup"||k==="k")move(dlg.cur-1);
 else if(k==="x"||k===" "){tick(cur().id,false,dlg.cur)}
 else if(k==="s")skip();
 else if(k==="a"){if(inFolder().length>1||rulePattern()){dlg.all=!dlg.all;drawSort()}}
 else if(k==="n")newKindInSort("");
 else if(n>=0&&fileOrder()[n]){dlg.kind=fileOrder()[n];drawSort()}
 else return;
 e.preventDefault();
},true);

/* ---------- the drawer's changes ---------- */
/* After a save in place: reload once the click that ended the edit is over, on whatever that click opened. */
let held=false;
document.addEventListener("pointerdown",()=>{held=true},true);
document.addEventListener("pointerup",()=>{held=false},true);
const settle=fn=>held?document.addEventListener("pointerup",()=>setTimeout(fn,150),{once:true}):setTimeout(fn,150);
const label=x=>x.title+" ("+x.project+", "+x.id+")";
const newerOptions=i=>ITEMS.filter(x=>x!==i&&x.status==="current"&&!x.inbox&&!x.supersedes).sort((a,b)=>(a.project!==i.project)-(b.project!==i.project)||a.title.localeCompare(b.title));
/** "Replaced by" and "Close it", folded away. */
function moreHtml(i){
 const r=K[i.kind]&&K[i.kind].retention,edit=!i.missing&&i.status!=="deleted";
 const more=(!i.inbox&&i.status!=="superseded"&&i.status!=="deleted"?'<p class="lbl">Replaced by a newer one?</p><div class="row2"><input id="ro" list="rl" placeholder="Type to find the newer document" aria-label="Newer document" autocomplete="off"><datalist id="rl">'+newerOptions(i).map(x=>'<option value="'+esc(label(x))+'">').join("")+'</datalist><button class="btn" id="rb">Mark replaced</button></div>':"")+
  (edit&&r&&r!=="keep"&&r.closed_days&&!i.closedAt?'<p class="lbl">Work finished? It '+(r.then==="hide"?"is hidden from search ":"goes on the delete list ")+r.closed_days+' days after closing'+(r.delete_days?" and goes on the delete list at "+r.delete_days:"")+'. No undo.</p><button class="btn" id="cl">Close it</button>':"");
 return more?'<details class="fold"><summary>More</summary>'+more+'<div class="err" id="xe" role="alert"></div></details>':""}
/** Beside Open: show the file in its folder, and delete the document for good. */
function fileButtons(i){
 if(i.status==="deleted")return "";
 return (i.unit!=="url"&&!i.missing?'<button class="btn" id="rv">Open in Finder</button>':"")+'<button class="btn danger" id="rm">Delete</button>'}
/** An unsorted document: the likely kinds, one click each. */
function sortingHtml(i){
 const chip=k=>'<button class="pick" data-pick="'+k+'" style="--c:'+color(K[k].group)+'">'+ico(D.groups[K[k].group].icon,13)+esc(k)+(k===i.proposed?' <small>guess</small>':"")+'</button>';
 return '<div class="sorting">'+(i.proposed&&!K[i.proposed]?'<p>Guessed: <b>'+esc(i.proposed)+'</b>. No such kind yet. <button class="link" id="mk">Add it</button></p>':"")+'<p class="lbl">What is it?</p><div class="picks">'+likely(i).map(chip).join("")+'<button class="link" id="allk">All kinds</button></div><div id="sc"></div></div>'}
/** One line per kind for the list in the drawer. */
function short(k,i){
 const r=K[k].retention;
 if(r==="keep")return "Kept for good";
 if(r.then==="hide")return "Hidden after "+r.fallback_days+" days without a change"+(r.closed_days?", or "+r.closed_days+" after its work closes":"")+(r.delete_days&&i.mode!=="linked"?"; delete list at "+r.delete_days:"");
 if(i.mode==="linked")return "Never deleted, it is outside the workspace";
 return "Delete list after "+r.fallback_days+" days"+(r.closed_days?", or "+r.closed_days+" after its work closes":"");
}
const LIKELY={md:["spec","research","report","log","meeting"],txt:["scratch","meeting","research"],png:["live-check","source"],jpg:["live-check","source"],csv:["source","scratch"],sql:["source","scratch","tool"],json:["source","tool","scratch"]};
const likely=i=>{const l=i.unit==="url"?["link"]:LIKELY[(i.location.match(/\.(\w+)$/)||[])[1]]||["live-check","source","proto"];return [...new Set([i.proposed,...l])].filter(k=>k&&K[k]&&k!=="unsorted").slice(0,4)};
/** What the drawer can change. Called after it is drawn; edit is false for a missing or deleted document. */
function wireDrawer(i,edit){
 const d=$("#drawer"),q=s=>d.querySelector(s),note=i.meta.note||"";
 if(q("#rv"))q("#rv").onclick=async()=>{await call("reveal",{id:i.id});flash=null};
 if(q("#rm"))q("#rm").onclick=()=>{
  if(q("#rmyes"))return;
  const what=i.unit==="url"?"Removes this link from the catalog.":i.missing?"The file is already gone; this removes it from the catalog.":"Deletes "+(i.unit==="folder"?"this folder and everything in it":"this file")+" from disk for good. It does not go to the Trash, and there is no undo.";
  q(".acts2").insertAdjacentHTML("afterend",'<div class="confirm" role="alert"><p>'+what+(i.unit==="url"?"":" <code>"+esc(i.location)+"</code>")+'</p><div class="row2"><button class="btn danger" id="rmyes">Delete</button><button class="btn" id="rmno">Cancel</button></div><div class="err" id="rme"></div></div>');
  const box=q("#rmyes").closest(".confirm");
  q("#rmno").onclick=()=>{box.remove();q("#rm").focus()};
  q("#rmyes").onclick=async()=>{q("#rmyes").disabled=true;const res=await call("delete",{id:i.id});if(res.ok)return reload();q("#rme").textContent=res.message;q("#rmyes").disabled=false};
  q("#rmno").focus()};
 if(i.unit!=="url"&&!i.missing&&i.status!=="deleted")loadPreview(i.id).then(p=>{
  const at=q(".ov");if(!at||d.dataset.id!==i.id)return;
  const html=p.image?picture(i):p.rows?'<table>'+p.rows.map((r,n)=>'<tr>'+r.map(c=>(n?'<td>':'<th>')+esc(c)).join("")).join("")+'</table>':p.para?'<p>'+esc(p.para)+'</p>':"";
  at.innerHTML=html;at.hidden=!html});
 /* change the kind: one click and Undo; a kind that deletes says so first */
 let busy=false;
 const apply=async k=>{if(busy)return;busy=true;const res=await call("edit",{id:i.id,kind:k});busy=false;if(!res.ok)return;flash="Now "+k+". ";undo={id:i.id,kind:i.kind,proposed:i.proposed};reload(i.id)};
 const pick=(k,box)=>{
  const old=d.querySelector(".confirm");if(old)old.remove();
  const rk=K[k].retention;
  if(rk==="keep"||(rk.then!=="delete"&&!rk.delete_days)||i.mode==="linked")return apply(k);
  box.insertAdjacentHTML("afterend",'<div class="confirm" role="alert"><p>'+consequence(k,[i])+'</p><div class="row2"><button class="btn sure" id="yes">Set as '+esc(k)+'</button><button class="btn" id="no">Cancel</button></div></div>');
  q("#yes").onclick=()=>apply(k);q("#no").onclick=()=>{q(".confirm").remove();box.focus()};q("#yes").focus()};
 const menu=(open,from)=>{const m=q("#km"),b=q("#kb");if(!m)return;m.hidden=!open;b.setAttribute("aria-expanded",open);
  for(const o of $$("#fb,#pb",d))o.setAttribute("aria-expanded",false);
  if(!open)return;
  m.from=from||b;
  m.innerHTML=kindNames().map(k=>'<button class="kopt'+(k===i.kind?" on":"")+'" data-k="'+k+'" style="--c:'+color(K[k].group)+'"'+(k===i.kind?' aria-current="true"':"")+'>'+ico(D.groups[K[k].group].icon,15)+'<span><b>'+esc(k)+'</b><small>'+esc(short(k,i))+'</small></span></button>').join("");
  for(const o of $$(".kopt",m))o.onclick=()=>o.dataset.k===i.kind?menu(false):pick(o.dataset.k,o);
  placeMenu(m);(m.querySelector(".on")||m.firstChild).focus()};
 /* Features are changed the same way, one a click; the names are the project's list in kinds.yaml. */
 const featureMenu=open=>{const m=q("#km"),b=q("#fb");m.hidden=!open;b.setAttribute("aria-expanded",open);for(const o of $$("#kb,#pb",d))o.setAttribute("aria-expanded",false);
  if(!open)return;
  m.from=b;
  const list=featureList(i.project),has=f=>i.features.includes(f);
  m.innerHTML=list.map(f=>'<button class="kopt'+(has(f)?" on":"")+'" style="--c:var(--accent)" data-ft="'+esc(f)+'" aria-pressed="'+has(f)+'">'+ico(has(f)?"check":"tag",15)+'<span><b>'+esc(f)+'</b></span></button>').join("");
  for(const o of $$(".kopt",m))o.onclick=async()=>{if(busy)return;busy=true;const f=o.dataset.ft,res=await call("features",{id:i.id,features:list.filter(x=>x===f?!has(x):has(x))});busy=false;if(!res.ok)return;undo={id:i.id,features:i.features};reload(i.id)};
  placeMenu(m);(m.querySelector(".on")||m.firstChild).focus()};
 /* The other projects it is also for, one a click; its home project is where the file is. */
 const projectMenu=open=>{const m=q("#km"),b=q("#pb");m.hidden=!open;b.setAttribute("aria-expanded",open);for(const o of $$("#kb,#fb",d))o.setAttribute("aria-expanded",false);
  if(!open)return;
  m.from=b;
  const others=[...new Set([...D.projects,...i.also])].filter(p=>p!==i.project),has=p=>i.also.includes(p);
  const group=D.projectGroups[i.project],mates=group?D.projects.filter(p=>p!==i.project&&D.projectGroups[p]===group):[];
  const opt=(on,attr,icon,name,note)=>'<button class="kopt'+(on?" on":"")+'" style="--c:var(--accent)" '+attr+'>'+ico(icon,15)+'<span><b>'+esc(name)+'</b>'+(note?'<small>'+esc(note)+'</small>':"")+'</span></button>';
  m.innerHTML=opt(false,"disabled","docs",i.project,"the file is here")+
   others.map(p=>opt(has(p),'data-proj="'+esc(p)+'" aria-pressed="'+has(p)+'"',has(p)?"check":"docs",p)).join("")+
   (mates.length?opt(mates.every(has),"data-group",mates.every(has)?"check":"records","All of "+group,mates.join(", ")):"");
  const save=async next=>{if(busy)return;busy=true;const res=await call("also",{id:i.id,projects:next});busy=false;if(!res.ok)return;undo={id:i.id,also:i.also};reload(i.id)};
  for(const o of $$("[data-proj]",m))o.onclick=()=>{const p=o.dataset.proj;save(has(p)?i.also.filter(x=>x!==p):[...i.also,p])};
  if(mates.length)m.querySelector("[data-group]").onclick=()=>mates.every(has)?closeMenu():save([...new Set([...i.also,...mates])]);
  placeMenu(m);(m.querySelector(".on")||m.querySelector(".kopt:not(:disabled)")).focus()};
 if(q("#pb"))q("#pb").onclick=()=>projectMenu(q("#km").hidden||q("#km").from!==q("#pb"));
 if(q("#fb"))q("#fb").onclick=()=>featureMenu(q("#km").hidden||q("#km").from!==q("#fb"));
 if(q("#kb"))q("#kb").onclick=()=>menu(q("#km").hidden||q("#km").from===q("#fb")||q("#km").from===q("#pb"));
 if(q("#allk"))q("#allk").onclick=()=>menu(q("#km").hidden,q("#allk"));
 for(const b of $$("[data-pick]",d))b.onclick=()=>pick(b.dataset.pick,b);
 if(q("#mk"))q("#mk").onclick=()=>{closeItem();openKind(i.proposed)};

 /* title and note change where they are */
 for(const [el,field,was] of [[q("#et"),"title",i.title],[q("#en"),"note",note]]){if(!el)continue;
  el.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();el.blur()}else if(e.key==="Escape"){e.preventDefault();e.stopPropagation();el.textContent=was;el.blur()}};
  el.onblur=async()=>{const v=el.textContent.trim();if(v===was){el.textContent=was;return}
   const res=await call("edit",{id:i.id,[field]:v});if(!res.ok){el.textContent=was;return}
   settle(()=>{if(dlg){dlg.dirty=true;return}reload(d.classList.contains("open")?d.dataset.id:null)})}}

 const after=async(action,input)=>{if(busy)return;busy=true;const res=await call(action,input);busy=false;if(!res.ok){q("#xe").textContent=res.message;return}reload(i.id)};
 if(q("#rb"))q("#ro").oninput=()=>{const b=q("#rb");delete b.dataset.sure;b.textContent="Mark replaced";b.classList.remove("sure")};
 if(q("#rb"))q("#rb").onclick=e=>{const others=newerOptions(i),x=others.find(x=>label(x)===q("#ro").value);if(x&&!e.target.dataset.sure){e.target.dataset.sure=1;e.target.textContent="Yes, replace it";e.target.classList.add("sure");return}after("replace",{old:i.id,by:x&&x.id})};
 if(q("#cl"))q("#cl").onclick=e=>{if(e.target.dataset.sure)return after("close",{id:i.id});e.target.dataset.sure=1;e.target.textContent="Yes, close it";e.target.classList.add("sure")};
};

/* The kind menu floats above the drawer: next to its button, up or down, whichever has room. */
const openMenu=()=>{const m=$("#km");return m&&!m.hidden?m:null};
function placeMenu(m){
 const a=m.from.getBoundingClientRect(),c=$("#drawer .dbadges").getBoundingClientRect(),below=innerHeight-a.bottom-16,above=a.top-16;
 m.style.maxHeight="320px";const up=below<Math.min(m.scrollHeight+2,320)&&above>below;
 m.style.left=c.left+"px";m.style.width=c.width+"px";m.style.top=up?"auto":a.bottom+8+"px";m.style.bottom=up?innerHeight-a.top+8+"px":"auto";
 m.style.maxHeight=Math.min(320,up?above:below)+"px"}
function closeMenu(){const m=openMenu();if(!m)return;m.hidden=true;for(const b of $$("#kb,#fb,#pb"))b.setAttribute("aria-expanded",false);
 if(!document.activeElement||document.activeElement===document.body||m.contains(document.activeElement))m.from.focus()}
/* capture phase: Escape closes the menu before it can close the drawer */
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&openMenu()){e.stopPropagation();closeMenu()}},true);
/* The first click outside an open menu only closes it. */
document.addEventListener("click",e=>{const m=openMenu();if(!m||m.contains(e.target)||m.from.contains(e.target)||e.target.closest("#kb,#fb,#pb"))return;e.preventDefault();e.stopPropagation();closeMenu()},true);
/* Tabbing away closes it; a mouse press is left to the click below. */
document.addEventListener("focusout",e=>{const m=held?null:openMenu(),to=e.relatedTarget;if(m&&to&&!m.contains(to)&&to!==m.from)closeMenu()});
$("#drawer").addEventListener("scroll",()=>{const m=openMenu();if(m)placeMenu(m)});
addEventListener("resize",()=>{const m=openMenu();if(m)placeMenu(m)});

/** The line "New kind" adds, as the catalog writes it. */
const yamlKind=(name,v)=>name+": { group: "+v.group+", describe: "+JSON.stringify(v.describe)+", retention: "+(v.retention==="keep"?"keep":"{ fallback_days: "+v.retention.fallback_days+", then: "+v.retention.then+" }")+" }";
/* ---------- keeping itself current ---------- */
const STALE=5*60*1000;
const stale=()=>!D.lastScan||Date.now()-Date.parse(D.lastScan.at)>STALE;
/** Something on screen that a reload would throw away. */
const occupied=()=>{const a=document.activeElement;
 return !!(dlg||st.dd||held||own||!dropHint.hidden||$("#drawer").classList.contains("open")||$("#toast").classList.contains("act")||a&&a.matches&&a.matches("input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]"))};
let pending=false,checking=false;
/** Shows what a check found, now or as soon as the page is free: it hears of things closing, it does not keep looking. */
function show(){
 if(pending)return;
 if(!occupied())return reload();
 pending=true;
 const ends=["focusout","pointerup","dragend"],later=()=>setTimeout(go,150),seen=new MutationObserver(later);
 function go(){if(!pending||occupied())return;pending=false;seen.disconnect();for(const e of ends)document.removeEventListener(e,later);reload()}
 seen.observe(document.body,{subtree:true,attributes:true,attributeFilter:["class","hidden"]});
 for(const e of ends)document.addEventListener(e,later)}
/** workspace reconcile, then the reload that shows it. Refresh asks for it; asked by the page itself, a failure is left for next time. */
async function check(asked){
 if(checking)return;
 const b=$("#refresh");checking=true;b.disabled=true;b.textContent="Checking…";
 const r=await post("check",{});
 checking=false;b.disabled=false;b.textContent="Refresh";
 if(r.ok)show();
 else if(asked){toast(r.message);clearTimeout(toast.t);toast.t=setTimeout(()=>$("#toast").classList.remove("on"),4000)}}
/** When the page is opened, and when it comes back into view. */
function keepCurrent(){
 if(!D.catalog)return;
 const auto=()=>{if(!document.hidden&&stale())check(false)};
 $("#refresh").onclick=()=>check(true);
 document.addEventListener("visibilitychange",auto);auto()}
/* ---------- wiring ---------- */
/** Puts back what a reload would lose. Runs before the first render. */
function restore(){
 let s=null;try{s=JSON.parse(sessionStorage.getItem(STATE_KEY));sessionStorage.removeItem(STATE_KEY)}catch(e){}
 if(s)Object.assign(st,{mode:s.mode,when:s.when,q:s.q,sort:s.sort,view:s.view,shown:s.shown,allF:s.allF,projects:new Set(s.projects),kinds:new Set(s.kinds),features:new Set(s.features),off:new Set(s.off),status:new Set(s.status),open:new Set(s.open)});
 return s}
/** Runs after the first render: reopen the document, say the confirmation again, offer Undo. */
function after(s){
 if($("#al")){$("#al").onclick=openLink;$("#ak").onclick=openKind}
 keepCurrent();
 if(!s)return;
 scrollTo(0,s.y);if(s.drawer)openItem(s.drawer);
 if(s.flash){toast(s.flash);clearTimeout(toast.t);toast.t=setTimeout(()=>$("#toast").classList.remove("on"),4000)}
 const u=s.undo,t=$("#toast"),off=()=>t.classList.remove("on","act");
 if(!u)return;
 const b=document.createElement("button");b.id="undo";b.textContent="Undo";t.classList.add("act");t.appendChild(b);
 clearTimeout(toast.t);toast.t=setTimeout(off,8000);
 b.onclick=async()=>{off();const r=u.also?await call("also",{id:u.id,projects:u.also}):u.features?await call("features",{id:u.id,features:u.features}):await call("edit",{id:u.id,kind:u.kind,proposed:u.proposed||undefined});if(r.ok)reload(u.id)}}
ACT={openSort,sortingHtml,fileButtons,moreHtml,wireDrawer,restore,after};
/* The dashboard asks before it reloads the whole page, then has this page keep its filters and view as for its own. */
globalThis.sqHeld=occupied;
globalThis.sqKeep=()=>keep(null);
`;
