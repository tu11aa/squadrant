// #1269: the Planner page's script: its state, how it is drawn, and what clicks, keys and drags do. Plain text to the
// build. A redraw patches the page in place, so an open drawer, typed text, the scroll and the focus stay.
export const CLIENT_SCRIPT = String.raw`
var pl=document.getElementById('pl'),layer=document.getElementById('layer'),toastEl=document.getElementById('toast');
var M=null,mark='',down='',built='',stale=false;
function load(k,d){try{var v=JSON.parse(localStorage.getItem(k));return v&&typeof v==='object'?Object.assign(d,v):d;}catch(e){return d;}}
function store(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}
/** What this browser remembers: the filters, and what the operator has seen. */
var V=load('sq-planner-view',{group:null,off:{},when:'any',colf:{backlog:'any',done:'today'},kids:true,dropped:false,fold:false});
var seen=load('sq-planner-seen',{base:0,log:0,cards:{}});
if(!seen.base){seen.base=Date.now();store('sq-planner-seen',seen);}
/** What only this page knows. */
var S={now:Date.now(),fresh:{},changed:{},menu:null,goal:null,open:null,stack:[],tab:'docs',full:{},whole:false,form:null,drafts:{},dialogs:{},modal:null,draft:null,plans:{},
  q:'',butler:false,bp:null,logOpen:false,logf:'all',logSeen:seen,back:false,btab:'goals',hf:'all',looseOpen:false,dropOpen:false,ending:null,merging:null,reaching:null,addg:null,gop:null,gadd:null,gd:{},anim:0,drag:null,
  view:'board',setp:null,sets:{},setErr:'',refused:null,addrun:false,planOf:null,yaml:{},reports:{},rq:'',rwhen:'week',rfrom:'',rto:'',run:0,runs:{}};
// A reload for a newer build keeps the view and the report's dates; the dashboard around this page calls sqKeep before its own.
try{Object.assign(S,JSON.parse(sessionStorage.getItem('sq-planner-at')));sessionStorage.removeItem('sq-planner-at');}catch(e){} // storage off: the reload lands on the board
globalThis.sqKeep=function(){try{sessionStorage.setItem('sq-planner-at',JSON.stringify({view:S.view,rwhen:S.rwhen,rfrom:S.rfrom,rto:S.rto}));}catch(e){}}; // storage off: as above
function saveView(){store('sq-planner-view',V);}
function goalKey(g){return g.scope+'/'+g.id;}
function goalAt(k){return M.board.goals.filter(function(g){return goalKey(g)===k;})[0];}

// ── drawing ──
function nodeKey(n){if(n.nodeType!==1)return '';var a=n.getAttribute('data-act');return n.getAttribute('data-k')||n.id||(a?'a:'+a+':'+(n.getAttribute('data-i')||''):'');}
function sync(a,b){
  var old=[].slice.call(a.childNodes),keyed={},free=[];
  old.forEach(function(n){var k=nodeKey(n);if(!k)free.push(n);else if(!keyed[k])keyed[k]=n;});
  var plan=[].slice.call(b.childNodes).map(function(n){var k=nodeKey(n),m=null,i;
    if(k){m=keyed[k];if(m&&m.nodeName===n.nodeName)delete keyed[k];else m=null;return [n,m];}
    for(i=0;i<free.length;i++)if(free[i].nodeName===n.nodeName){m=free[i];free.splice(0,i+1);break;}
    return [n,m];});
  var keep=new Set(plan.map(function(p){return p[1];}));
  old.forEach(function(n){if(!keep.has(n))a.removeChild(n);});
  var cur=a.firstChild;
  plan.forEach(function(p){var m=p[1];
    if(!m){a.insertBefore(p[0],cur);return;}
    if(m===cur)cur=cur.nextSibling;else a.insertBefore(m,cur);
    patch(m,p[0]);});
}
function patch(m,n){
  if(m.nodeType!==1){if(m.data!==n.data)m.data=n.data;return;}
  if(m.isEqualNode(n))return;
  var v=m.getAttribute('data-v'),nv=n.getAttribute('data-v'),i,at;
  for(i=m.attributes.length-1;i>=0;i--){at=m.attributes[i].name;if(!n.hasAttribute(at))m.removeAttribute(at);}
  for(i=0;i<n.attributes.length;i++){at=n.attributes[i];if(m.getAttribute(at.name)!==at.value)m.setAttribute(at.name,at.value);}
  // What is typed belongs to the operator; a menu that is open is left alone.
  if(m.nodeName==='TEXTAREA'){if(nv!==null&&nv!==v&&m!==document.activeElement)m.value=nv;return;}
  if(m.nodeName==='SELECT'&&m===document.activeElement)return;
  if(m.nodeName!=='INPUT')sync(m,n);
  if(nv!==null&&nv!==v&&m!==document.activeElement){if(m.type==='checkbox')m.checked=nv==='1';else m.value=nv;}
}
function draw(el,html){if(el.__html===html)return;el.__html=html;var t=document.createElement('template');t.innerHTML=html;sync(el,t.content);}

function groupSeg(){return '<div class="seg" role="group" aria-label="Project group">'+M.groups.map(function(x){var w=x.id===V.group?0:waitingIn(M,x.id).length;return '<button type="button" class="'+(x.id===V.group?'on':'')+'" aria-pressed="'+(x.id===V.group)+'" data-group="'+esc(x.id)+'">'+esc(x.name)+(w?'<span class="sh-cnt" title="'+w+' waiting for you">'+w+'</span>':'')+'</button>';}).join('')+'</div>';}
function render(){
  // The browser cancels a drag whose card is redrawn.
  if(S.drag)return;
  if(stale&&!held()){sqKeep();location.reload();return;}
  S.now=Date.now();
  if(!M){draw(pl,'<div class="later"><h2>The board cannot be read</h2><p>'+esc(down||'Asking the daemon.')+'</p></div>');return;}
  if(!M.groups.length){draw(pl,'<div class="later"><h2>No board yet</h2><p>No project runs the commander. Switch one on in a terminal: squadrant commander on &lt;project&gt;</p></div>');draw(layer,'');return;}
  if(!grp())V.group=M.groups[0].id;
  if(S.goal){S.goal=goalAt(goalKey(S.goal))||null;if(S.goal&&(S.goal.scope!==V.group||S.goal.state==='let-go'||S.goal.state==='deleted'))S.goal=null;}
  if(!S.bp||grp().projects.indexOf(S.bp)<0)S.bp=grp().projects[0];
  if(S.open){if(!M.by[S.open]){S.open=null;S.stack=[];}else see(S.open);}
  if(S.gop&&!goalAt(S.gop)){S.gop=null;S.stack=[];}
  Object.keys(S.gd).forEach(function(k){var g=goalAt(k);if(!g||g.state!=='open')delete S.gd[k];else pruneDraft(g);});
  if(S.ending&&(!M.by[S.ending.key]||ended(M.by[S.ending.key])))S.ending=null;
  if(S.merging){if(!M.by[S.merging.key]||ended(M.by[S.merging.key]))S.merging=null;else if(S.merging.other&&(!M.by[S.merging.other]||ended(M.by[S.merging.other])))S.merging.other=null;}
  if(S.planOf&&(goalAt(S.planOf)||{}).state!=='open')S.planOf=null;
  if(S.reaching&&(goalAt(S.reaching.g)||{}).state!=='open')S.reaching=null;
  S.changed=changedCards(M,seen);
  var active=document.activeElement,fid=active&&active!==document.body?active.id:'',sel=null;
  try{if(fid&&active.selectionStart!==undefined&&active.selectionStart!==null)sel=[active.selectionStart,active.selectionEnd];}catch(e){}
  var g=grp(),n=waitingIn(M,V.group).length,news=notes(M).filter(function(x){return isNews(x,seen);}).length,loose=looseIn().length,gone=droppedIn().length,G=S.goal,gw=M.board.goals.filter(function(x){return x.scope===V.group&&x.state==='open'&&(x.allDone||nextPhase(x));}).length;
  var q=S.q.trim(),found=q?M.groups.map(function(x){return [x,M.board.tasks.filter(function(c){return M.scope[c.project]===x.id&&matches(c,q);}).length];}):[];
  var here=found.filter(function(f){return f[0].id===V.group;}).map(function(f){return f[1];})[0],other=found.filter(function(f){return f[0].id!==V.group&&f[1];}).map(function(f){return f[0].name+': '+f[1];}).join(', ');
  var waits=[n?n+' card'+(n>1?'s':''):'',gw?gw+' goal'+(gw>1?'s':''):''].filter(Boolean).join(' and ');
  draw(pl,'<div class="pl-top"><div><h1>Planner</h1><p'+(down?' class="down"':'')+'>'+(stale?'New version. This page reloads once nothing is open or typed. ':'')+(down?'The daemon does not answer. '+boardAge(M.board.at,S.now):waits?waits+(n+gw>1?' wait':' waits')+' for you in '+esc(g.name)+'.':'Nothing waits for you in '+esc(g.name)+'.')+'</p></div>'+viewNav()+'<span class="sp"></span>'+
    (loose?'<button type="button" class="btn" data-act="loose" title="Sessions that hold no card">'+ic('crew',15)+'Without a card<span class="h-count">'+loose+'</span></button>':'')+
    (gone?'<button type="button" class="btn" data-act="dropped" title="Dropped cards">'+ic('x',15)+'Dropped<span class="h-count">'+gone+'</span></button>':'')+
    '<button type="button" class="btn" data-act="log">'+ic('bell',15)+'Notifications'+(news?'<span class="sh-cnt">'+(news>99?'99+':news)+'</span>':'')+'</button><button type="button" class="btn pri" data-act="new">'+ic('plus',15)+'New card</button></div>'+
    (S.view!=='board'?(M.groups.length>1?'<div class="pl-bar">'+groupSeg()+'</div>':'')+'<div class="scroll" data-k="view:'+S.view+'">'+(S.view==='settings'?settingsHtml():reportHtml())+'</div>':
    '<div class="pl-bar">'+groupSeg()+
    g.projects.map(function(p){var on=!V.off[p];return '<button type="button" class="chip'+(on?' on':'')+'" style="--c:'+colour(p)+'" data-proj="'+esc(p)+'" aria-pressed="'+on+'"><i></i>'+esc(p)+'</button>';}).join('')+
    '<div class="seg" role="group" aria-label="Child cards"><button type="button" class="'+(V.kids?'on':'')+'" aria-pressed="'+V.kids+'" data-kids="1">All cards</button><button type="button" class="'+(V.kids?'':'on')+'" aria-pressed="'+!V.kids+'" data-kids="0">Parents only</button></div>'+
    '<input id="pl-q" type="search" class="search" data-v="'+esc(S.q)+'" value="'+esc(S.q)+'" placeholder="Search by number or title" aria-label="Search cards" autocomplete="off">'+
    '<span class="sp" style="margin-left:auto"></span><span class="lbl">Board shows</span><div class="seg" role="group" aria-label="Board filter">'+[['today','Today'],['week','This week'],['month','This month'],['any','Everything']].map(function(w){return '<button type="button" class="'+(V.when===w[0]?'on':'')+'" aria-pressed="'+(V.when===w[0])+'" data-when="'+w[0]+'">'+w[1]+'</button>';}).join('')+'</div></div>'+
    '<div class="pl-body">'+goalsHtml()+'<div class="pl-main">'+(q?'<div class="gnote" data-k="qnote" style="--c:var(--accent)"><span>'+(here?here+(here>1?' cards match':' card matches'):'No card matches')+' <b>'+esc(q)+'</b>. All filters are paused.'+(other?' Also on '+esc(other)+'.':'')+'</span><button type="button" class="btn sm" data-qclear="1">Clear the search</button></div>':'')+(G?'<div class="gnote" style="--c:'+hz(G)[2]+'">'+ic('target',15)+'<span>Every card of '+gnum(G)+'<b>'+esc(G.text)+'</b>. All filters are paused.</span><button type="button" class="btn sm" data-gclear="1">Show the whole board</button></div>':'')+'<div class="board" data-k="board">'+COLS.map(colHtml).join('')+'</div></div></div>'));
  var log=document.getElementById('bulog'),was=log&&log.getAttribute('data-n');
  draw(layer,(S.open?drawerHtml(M.by[S.open]):S.gop?goalDrawer(goalAt(S.gop)):S.logOpen?logHtml():S.back?histHtml():S.looseOpen?looseHtml():S.dropOpen?droppedHtml():S.planOf?planHtml():S.run?runHtml():'')+(S.modal?modalHtml():'')+(S.ending?endHtml():'')+(S.merging?mergeHtml():'')+(S.reaching?reachHtml():'')+butlerHtml());
  log=document.getElementById('bulog');if(log&&log.getAttribute('data-n')!==was)log.scrollTop=log.scrollHeight;
  if(fid&&document.activeElement!==active){var f=document.getElementById(fid);if(f){f.focus({preventScroll:true});if(sel)try{f.setSelectionRange(sel[0],sel[1]);}catch(e){}}}
  dialogs();
}
function focus(id){var e=document.getElementById(id);if(e){e.focus();if(e.value&&e.setSelectionRange)e.setSelectionRange(e.value.length,e.value.length);}}
var toastT;
function toast(m,bad,undo){toastEl.textContent=/^g\d/.test(m)?m:m.charAt(0).toUpperCase()+m.slice(1);
  if(undo){var b=document.createElement('button');b.type='button';b.className='btn sm';b.style.marginLeft='12px';b.textContent='Undo';b.onclick=function(){toastEl.hidden=true;undo();};toastEl.appendChild(b);}
  toastEl.hidden=false;clearTimeout(toastT);toastT=setTimeout(function(){toastEl.hidden=true;},bad||undo?8000:4200);}

// ── reading ──
function get(path){return fetch(path,{cache:'no-store'}).then(function(r){return r.ok?r.json():r.text().then(function(t){throw new Error(t||'The dashboard answered '+r.status);});},function(){throw new Error('The dashboard does not answer');});}
/** A reload would lose this. */
function held(){return !!(S.open||S.modal||S.draft||S.form||S.addg||S.gop||S.ending||S.merging||S.reaching||S.planOf||S.logOpen||S.back||S.looseOpen||S.dropOpen||S.butler||S.menu||S.q||S.rq||S.run||S.view==='settings')||
  Object.keys(S.plans).length>0||M&&M.board.goals.some(goalDirty)||Object.keys(running).length>0||Object.keys(S.drafts).some(function(k){return S.drafts[k].trim();})||Object.keys(S.yaml).some(function(p){return S.yaml[p].text!==null;});}
// The dashboard around this page asks before it reloads the whole of it.
globalThis.sqHeld=held;
function take(r){if(r.page){if(!built)built=r.page;else if(r.page!==built)stale=true;}if(r.error){down=r.error;return;}down='';mark=r.mark;if(r.data){M=model(r.data);if(S.open)details(S.open);}else if(M)M.board.at=Date.now();}
var asking=null;
/** Read the board. A read that started before a change cannot show it, so a refresh waits for it and asks again. */
function poll(){return asking||(asking=get('data?have='+encodeURIComponent(mark)).then(take,function(e){down=e.message;}).then(function(){asking=null;render();}));}
function refresh(){return Promise.resolve(asking).then(function(){return poll();});}
setInterval(function(){if(!document.hidden)poll();},2000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)poll();});
function path(k){return k.split('/').map(encodeURIComponent).join('/');}
function details(k){return get('task/'+path(k)).then(function(r){S.full[k]=r;if(S.open===k)render();},function(){});}
/** The options of a dialog are read from the crew's screen, so only for one that is open, and again after a while. */
function dialogs(){M.board.tasks.forEach(function(c){var w=c.waiting,k=keyOf(c),d=S.dialogs[k];
  if(!w||w.kind!=='dialog'||!c.holder||!c.holder.crewTaskId){delete S.dialogs[k];return;}
  if(d&&d.since===w.since&&S.now-d.at<30000)return;
  // After a while a pick that changed nothing may be tried again.
  var n=S.dialogs[k]={since:w.since,at:S.now,options:d&&d.since===w.since?d.options:[],why:d&&d.since===w.since?d.why:''};
  // null: the crew's screen is still being read; ask again with the next poll.
  get('dialog/'+path(k)).then(function(r){if(S.dialogs[k]!==n)return;if(r.options){n.options=r.options;n.why=r.why;}else n.at=0;render();},function(){});});}
function see(k){var at=Date.now();if(seen.cards[k]&&at-seen.cards[k]<1000)return;seen.cards[k]=at;store('sq-planner-seen',seen);}

// ── changing ──
var running={},UNDO={'task.drop':'task.undo-drop','goal.reach':'goal.reopen','goal.let-go':'goal.reopen','goal.delete':'goal.reopen'};
function post(action,input){return fetch('act',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:action,input:input})}).then(function(r){return r.json();}).catch(function(){return {ok:false,message:'The dashboard does not answer. Nothing was changed as far as this page knows.'};});}
/** The daemon names a task by its id; a person knows it by its title. */
function named(text,p,made){return text.replace(/ and in 'squadrant task (?:show|status) [^']*', and you are told\./,'.').split(/('squadrant [^']*')/).map(function(x,i){return i%2?x:titled(x,p,made);}).join('');}
/** Not inside a command: that needs the id. */
function titled(text,p,made){return text.replace(/(^|[\s(])t\d+ (?=")/g,'$1').replace(/(^|[\s(])(t\d+)(?=[\s:.,;)]|$)/g,function(all,pre,id){var c=M.by[p+'/'+id],t=c?c.title:made&&made.id===p+'/'+id?made.title:'';return t?pre+'"'+t+'"':all;});}
/** One action through the door; the daemon's own sentence is shown. A second click on the same thing waits for the first. undo: what takes it back, when that is more than one action by name. */
function act(project,action,undo){
  var id=project+JSON.stringify(action);if(running[id])return Promise.resolve({ok:false});running[id]=1;
  return post('do',{project:project,action:action}).then(function(r){
    if(r.ok&&r.id&&r.id.indexOf('/')>0)S.fresh[r.id]=1;
    // Said at once: the read that follows may take as long as the daemon does.
    if(!r.open)toast(named(r.message,project,{id:r.id,title:action.title}),!r.ok,r.ok&&undo?undo:r.ok&&UNDO[action.type]?function(){act(project,{type:UNDO[action.type],id:action.id});}:undefined);
    return refresh().then(function(){delete running[id];return r;});});
}
function doCard(c,action,undo){action.id=c.id;see(keyOf(c));return act(c.project,action,undo);}
/** Into a goal, or off it. Undo brings the goal before back, and the card's phase there. */
function linkCard(c,goal){var was=c.goal||null,step=c.step;
  return doCard(c,{type:'task.link',goal:goal},function(){doCard(c,{type:'task.link',goal:was}).then(function(r){if(r.ok&&was&&step)doCard(c,{type:'task.edit',step:step});});});}
function move(c,to){return to==='done'&&movesOf(c).indexOf('done')>=0?ending(c,'done'):doCard(c,{type:'task.move',to:to});}

// ── done and drop: what becomes of the sessions (#1305) ──
var remember=load('sq-planner-close',{});
/** The open sessions of squadrant (a crew or a side session) that end with the card: its own, and those of the children that end with it. */
function endsWith(c,kind){return [c].concat(kidsOf(M,c).filter(function(s){return !ended(s)&&(kind==='drop'||s.finished);})).filter(function(s){var h=s.holder;return h&&(h.crewTaskId||h.side)&&['none','closed','failed'].indexOf(s.light)<0;});}
function working(c){return ['working','needs','starting'].indexOf(c.light)>=0;}
function finishCard(c,kind,close,plain){var a={type:'task.'+kind};if(!close)a.keepSessions=true;if(plain)a.noWorkflow=true;return doCard(c,a);}
/** Asked once per dialog: unsaved work per session. A check that fails is a reason too. */
function checkUnsaved(E,list){return Promise.all(list.map(function(s){var k=keyOf(s);return get('unsaved/'+path(k)).then(function(r){E.why[k]=r.why||'';},function(){E.why[k]='could not be checked';}).then(function(){if(S.ending===E)render();});}));}
function ending(c,kind,plain){
  // Its steps stopped: Done once more goes on with them.
  if(kind==='done'&&going(c)&&c.finishing.phase!=='pre'&&!plain)return doCard(c,{type:'task.done'});
  var list=endsWith(c,kind),runs=kind==='done'&&!plain&&!!doneRuns(c);if(!list.length&&!runs)return finishCard(c,kind,true,plain);
  var E={key:keyOf(c),kind:kind,why:{},box:null,every:false,plain:!!plain},known=remember[kind];
  function ask(){opener=document.activeElement;S.ending=E;render();focus('endgo');}
  var checked=checkUnsaved(E,list);
  // What Done runs reaches other people: it is always shown first.
  if(runs||typeof known!=='boolean'||list.some(working))return ask();
  // Remembered: acted on only when every check says nothing is at stake; a slow one brings the dialog.
  var slow=false,late=setTimeout(function(){slow=true;ask();},2000);
  checked.then(function(){if(slow)return;clearTimeout(late);if(list.some(function(s){return working(s)||E.why[keyOf(s)];}))ask();else finishCard(c,kind,known,plain);});
}
function dueOf(w){return w==='today'?M.board.today:w==='tomorrow'?addDay(M.board.today,1):M.ends[w];}
function anyProject(){return grp().projects[0];}
function doGoal(action){return act(anyProject(),action);}
function top(c){return parentOf(M,c)||c;}
/** The card a goal dropped on c is linked to; a done one stays itself, so that the door says why it keeps its goal. */
function linkable(c){return c.stage==='done'?c:top(c);}

// ── drawers and dialogs ──
var opener=null;
function openLayer(){S.anim=Date.now()+200;opener=document.activeElement;}
function scrollTop(){var d=document.querySelector('.drawer');return d?d.scrollTop:0;}
/** A card or a goal in the drawer. stacked: over the one that is open, which closing brings back. */
function openOne(card,goal,tab,stacked){
  var on=S.open||S.gop;
  if(on&&stacked){
    var up=S.stack[S.stack.length-1];
    if(up&&up.key===card&&up.goal===goal){closeOne();return;}
    if(S.open!==card||S.gop!==goal)S.stack.push({key:S.open,goal:S.gop,tab:S.tab,at:scrollTop()});
  }else{S.stack=[];if(!on)openLayer();}
  S.anim=Date.now()+200;S.open=card;S.gop=goal;S.gadd=S.planOf=null;S.logOpen=S.back=S.looseOpen=S.dropOpen=S.whole=false;S.menu=null;S.tab=tab;
  render();if(card)details(card);var d=document.querySelector('.drawer');if(d)d.focus({preventScroll:true});
}
function openCard(k,stacked){var c=M.by[k];if(c)openOne(k,null,kidsOf(M,c).length||goneOf(M,c).length?'subs':'docs',stacked);}
function openGoal(k,stacked){if(goalAt(k))openOne(null,k,'cards',stacked);}
/** Close the top one: a child goes back to its parent, a form keeps what was typed. */
function closeOne(){
  if(S.ending){S.ending=null;}
  else if(S.merging){S.merging=null;}
  else if(S.reaching){S.reaching=null;}
  else if(S.modal){readModal();if(S.modal.goal)S.plans[S.modal.goal]=S.modal;else S.draft=S.modal;S.modal=null;}
  else if((S.open||S.gop)&&S.stack.length){var b=S.stack.pop();S.open=b.key;S.gop=b.goal;S.gadd=null;S.tab=b.tab;S.whole=false;S.menu=null;render();if(b.key)details(b.key);var d=document.querySelector('.drawer');if(d){d.scrollTop=b.at;d.focus({preventScroll:true});}return;}
  else{
    if(S.logOpen){seen.log=Date.now();store('sq-planner-seen',seen);}
    if(!S.open&&!S.gop)S.run=0;S.open=S.gop=S.gadd=S.planOf=null;S.logOpen=S.back=S.looseOpen=S.dropOpen=false;S.stack=[];S.menu=null;
    if(S.form&&S.form.where!=='board')S.form=null;
  }
  render();
  if(opener&&document.contains(opener))opener.focus({preventScroll:true});opener=null;
}
function readModal(){var t=document.getElementById('nt'),m=S.modal;if(!t||!m)return;
  m.t=t.value;m.p=document.getElementById('np').value;m.d=document.getElementById('nd').value;m.h=document.getElementById('nh').value;m.s=document.getElementById('ns').checked;
  var g=document.getElementById('ng');if(g)m.g=g.value?M.scope[m.p]+'/'+g.value:'';}
function newCard(m){S.modal=m?S.plans[m.goal]||m:S.draft||{t:'',p:grp().projects.filter(function(p){return !V.off[p];})[0]||anyProject(),d:'',h:'',g:'',s:false};
  if(grp().projects.indexOf(S.modal.p)<0)S.modal.p=anyProject();if(m)delete S.plans[m.goal];else S.draft=null;opener=document.activeElement;render();focus('nt');}
function send(c){
  var f=S.form,k=draftKey(f),v=(S.drafts[k]||'').trim();
  if(!v&&f.kind!=='redo'){toast(f.kind==='answer'?'Write an answer first.':'Write what should change first.');focus('f-text');return;}
  doCard(c,f.kind==='answer'?{type:'task.answer',text:v,askedAt:f.asked}:f.kind==='revise'?{type:'task.revise-plan',comment:v}:v?{type:'task.redo',comment:v}:{type:'task.redo'}).then(function(r){
    // Typed on while it was sent: the rest stays.
    if(!r.ok||(S.drafts[k]||'').trim()!==v)return;delete S.drafts[k];if(S.form===f)S.form=null;render();});
}
function copyText(t,what){(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){toast(what+' copied.');},function(){toast('The browser did not allow it. Select the text and copy it.',1);});}

var ACTS={
  'new':function(){newCard();},
  butler:function(){S.butler=!S.butler;render();focus('bui');},
  log:function(){openLayer();S.logOpen=true;S.logSeen={base:seen.base,log:seen.log,cards:Object.assign({},seen.cards)};render();},
  loose:function(){openLayer();S.looseOpen=true;render();},
  reveal:function(c,el){post('reveal',{project:c.project,id:c.id,href:el.getAttribute('data-href')}).then(function(r){toast(r.message,!r.ok);});},
  dropped:function(){openLayer();S.dropOpen=true;render();},
  unhide:function(c,el){delete V.colf[el.closest('[data-col]').getAttribute('data-col')];S.goal=null;grp().projects.forEach(function(p){delete V.off[p];});saveView();render();},
  form:function(c,el){S.form={kind:el.getAttribute('data-kind'),key:keyOf(c),where:el.getAttribute('data-where')};if(S.form.kind==='answer')S.form.asked=c.question.askedAt;render();focus('f-text');},
  noform:function(){S.form=null;render();},
  send:send,
  pick:function(c,el){var d=S.dialogs[keyOf(c)],o=d&&d.options[+el.getAttribute('data-i')];if(!o||d.picked||!c.waiting)return;d.picked=o;d.at=Date.now();render();doCard(c,{type:'task.pick',option:o,prompt:c.waiting.text}).then(function(r){if(!r.ok){d.picked=null;render();}});},
  plan:function(c){move(c,'planning');},doit:function(c){move(c,'progress');},back:function(c){move(c,'backlog');},
  approve:function(c){doCard(c,{type:'task.accept-plan'});},
  done:function(c){ending(c,'done');},plain:function(c){ending(c,'done',true);},
  endplain:function(){if(S.ending){S.ending.plain=true;render();}},
  drop:function(c){S.menu=null;ending(c,'drop');},
  merge:function(c){S.menu=null;opener=document.activeElement;S.merging={key:keyOf(c),other:null,swap:false,q:''};render();focus('mq');},
  mergepick:function(c){var G=S.merging;G.other=keyOf(c);G.swap=staysFirst(M.by[G.key],c);render();focus('mergego');},
  mergeswap:function(){S.merging.swap=!S.merging.swap;render();},
  mergeback:function(){S.merging.other=null;S.merging.swap=false;render();focus('mq');},
  askagain:function(){store('sq-planner-close',{done:null,drop:null});remember={};S.menu=null;render();},
  reopen:function(c){doCard(c,{type:'task.reopen'});},
  resume:function(c){doCard(c,{type:'task.resume'});},
  retry:function(c){doCard(c,{type:'task.retry'});},
  close:function(c){doCard(c,{type:'task.close-session'});},
  mv:function(){S.menu=S.menu==='mv'?null:'mv';render();var b=document.querySelector('.mv .menu button');if(b)b.focus();},
  whole:function(){S.whole=true;render();},
  copy:function(c){copyText(c.holder.sessionId,'Session id');},
  unlink:function(c){linkCard(c,null).then(function(){var d=document.querySelector('.drawer');if(d&&S.gop&&!d.contains(document.activeElement))d.focus({preventScroll:true});});},
  linkto:function(c){linkCard(c,goalAt(S.gop).id).then(function(){if(S.gadd!==null&&document.activeElement===document.body)focus('gq');});},
  takein:function(c){linkCard(c,goalAt(S.gop).id);},
  copywt:function(c){copyText(c.worktree,'Worktree path');},
  // Each one starts programs in the daemon: more clicks on the card wait for the first.
  tab:function(c){var id='tab '+keyOf(c);if(running[id])return;running[id]=1;post('tab',{project:c.project,id:c.id}).then(function(r){delete running[id];toast(r.message,!r.ok);});},
  mkcard:function(c,el){act(el.getAttribute('data-p'),{type:'session.adopt',sessionId:el.getAttribute('data-s')});},
  dismiss:function(c,el){act(el.getAttribute('data-p'),{type:'session.dismiss',sessionId:el.getAttribute('data-s')});}
};
function focusAdd(){var b=document.querySelector('[data-gact=addc]');if(b)b.focus();}
var GACTS={
  fold:function(){V.fold=!V.fold;saveView();render();},
  back:function(){openLayer();S.back=true;render();},
  add:function(g,k){S.addg=k;render();focus('gin');},
  addc:function(){S.gadd='';render();focus('gq');},
  noaddc:function(){S.gadd=null;render();focusAdd();},
  undraft:function(g,k){delete S.gd[k];render();},
  plan:function(g){newCard({t:g.text,p:grp().projects.filter(function(p){return !V.off[p];})[0]||anyProject(),d:g.horizon==='day'?'today':g.horizon,h:'hard',s:true,goal:g.id,g:goalKey(g)});},
  del:function(g){doGoal({type:'goal.delete',id:g.id}).then(function(r){if(r.ok&&S.gop===goalKey(g))closeOne();});},
  // One after the other: the first opens a new phase, the others join it.
  takeall:function(g){openFollowUps(M,g).reduce(function(p,c){return p.then(function(){return linkCard(c,g.id);});},Promise.resolve());},
  start:function(g){doGoal({type:'goal.start',id:g.id});},
  carry:function(g){doGoal({type:'goal.carry',id:g.id});},
  letgo:function(g){doGoal({type:'goal.let-go',id:g.id});},
  reach:function(g){doGoal({type:'goal.reach',id:g.id}).then(function(r){if(r.open){opener=document.activeElement;S.reaching={g:goalKey(g),open:r.open};render();focus('reachgo');}});},
  reopen:function(g){doGoal({type:'goal.reopen',id:g.id});}
};

// ── clicks ──
// A click that began inside a dialog (selecting text) and ended outside it is not a click outside.
var pressed=null;
document.addEventListener('mousedown',function(e){pressed=e.target;});
document.addEventListener('click',function(e){
  var t=e.target,el;if(!t.closest||!M)return;
  if(t.closest('a[href="#"]'))e.preventDefault();
  if(S.menu&&!t.closest('.menu')&&!t.closest('[data-menu],[data-act=mv]')){S.menu=null;render();}
  if(S.addg&&!t.closest('#gform')){var gi=document.getElementById('gin');if(gi&&!gi.value.trim()){S.addg=null;render();}}
  if(el=t.closest('[data-menu]')){var id=el.getAttribute('data-menu');S.menu=S.menu===id?null:id;render();return;}
  if(el=t.closest('[data-colf]')){V.colf[el.getAttribute('data-colf')]=el.getAttribute('data-w');S.menu=null;saveView();render();return;}
  if(t.closest('[data-dropped]')){V.dropped=!V.dropped;S.menu=null;saveView();render();return;}
  if(el=t.closest('[data-moveto]')){S.menu=null;render();move(M.by[el.getAttribute('data-id')],el.getAttribute('data-moveto'));return;}
  if(el=t.closest('[data-openf]')){e.preventDefault();if(window.parent!==window&&window.parent.sqGo)window.parent.sqGo('panel:patrol',el.getAttribute('data-openf'));else toast('Patrol is the tab of that name in the dashboard.');return;}
  if(el=t.closest('[data-openg]')){openGoal(el.getAttribute('data-openg'),!!t.closest('.drawer'));return;}
  if(el=t.closest('[data-gact]')){var gk=el.getAttribute('data-g');GACTS[el.getAttribute('data-gact')](gk&&goalAt(gk),gk);return;}
  if(el=t.closest('[data-act]')){var c=el.getAttribute('data-id')&&M.by[el.getAttribute('data-id')];ACTS[el.getAttribute('data-act')](c,el);return;}
  if((el=t.closest('[data-goal]'))&&!t.closest('button,a')){var g=goalAt(el.getAttribute('data-goal'));S.goal=S.goal&&goalKey(S.goal)===goalKey(g)?null:g;render();return;}
  if(t.closest('[data-qclear]')){S.q='';render();focus('pl-q');return;}
  if(t.closest('[data-gclear]')){S.goal=null;render();return;}
  if(el=t.closest('[data-hf]')){S.hf=el.getAttribute('data-hf');render();return;}
  if(el=t.closest('[data-btab]')){S.btab=el.getAttribute('data-btab');render();return;}
  if(el=t.closest('[data-logf]')){S.logf=el.getAttribute('data-logf');render();return;}
  if(el=t.closest('[data-kids]')){V.kids=el.getAttribute('data-kids')==='1';saveView();render();return;}
  if(el=t.closest('[data-group]')){V.group=el.getAttribute('data-group');S.goal=S.addg=S.refused=null;S.addrun=false;S.run=0;saveView();render();readSets();readReport();return;}
  if(el=t.closest('[data-view]')){setView(el.getAttribute('data-view'));return;}
  if(el=t.closest('[data-rwhen]')){S.rwhen=el.getAttribute('data-rwhen');render();return;}
  if(el=t.closest('[data-run]')){openRun(+el.getAttribute('data-run'));return;}
  if(el=t.closest('[data-setp]')){S.setp=el.getAttribute('data-setp');S.refused=null;render();readSets();return;}
  if(el=t.closest('[data-mode]')){setMode(el.getAttribute('data-mode'));return;}
  if(el=t.closest('[data-xact]')){var xg=el.getAttribute('data-g');XACTS[el.getAttribute('data-xact')](xg&&goalAt(xg),el);return;}
  if(el=t.closest('[data-showc]')){openCard(el.getAttribute('data-showc'));return;}
  if(el=t.closest('[data-proj]')){var p=el.getAttribute('data-proj');if(V.off[p])delete V.off[p];else V.off[p]=1;saveView();render();return;}
  if(el=t.closest('[data-when]')){V.when=el.getAttribute('data-when');saveView();render();return;}
  if(el=t.closest('[data-tab]')){S.tab=el.getAttribute('data-tab');render();return;}
  if(el=t.closest('[data-ask]')){act(S.bp,{type:'chat.ask',text:el.getAttribute('data-ask')});return;}
  if((el=t.closest('[data-openc]'))&&!t.closest('button,textarea,select,a:not([data-openc])')){openCard(el.getAttribute('data-openc'),!!t.closest('.drawer'));return;}
  if(el=t.closest('[data-close]')){if(t.closest('button[data-close],a[data-close]')||(t===el&&pressed===el))closeOne();return;}
  if((el=t.closest('[data-card]'))&&!t.closest('textarea,button,a')){if(!String(window.getSelection()))openCard(el.getAttribute('data-card'));}
});
document.addEventListener('input',function(e){var k=e.target.getAttribute&&e.target.getAttribute('data-draft');if(k)S.drafts[k]=e.target.value;else if(k=e.target.getAttribute&&e.target.getAttribute('data-gd'))typeGoal(goalAt(S.gop),k,e.target.value);else if(e.target.id==='gq'){S.gadd=e.target.value;render();}else if(k=e.target.getAttribute&&e.target.getAttribute('data-yaml')){var Y=yamlOf(k);if(Y.text===null)Y.was=(setOf(k).file||{}).text||'';Y.text=e.target.value;Y.msg=null;Y.ok=false;render();}else if(e.target.id==='rfind'){S.rq=e.target.value;render();}else if(e.target.id==='pl-q'){S.q=e.target.value;render();}else if(e.target.id==='mq'&&S.merging){S.merging.q=e.target.value;render();}});
var dueT={};
function setDue(k,t){clearTimeout(dueT[k]);var c=M.by[k];if(!c||(t.validity&&t.validity.badInput)||t.value===(c.due||'')||(t.value&&t.value<'2000'))return;doCard(c,{type:'task.due',due:t.value||null}).then(function(r){if(!r.ok)t.value=t.getAttribute('data-v');});}
document.addEventListener('change',function(e){var t=e.target,k;
  // A date is typed part by part, and each part is a change: wait for the rest of it.
  if(t.id==='rfrom'||t.id==='rto'){clearTimeout(rangeT);rangeT=setTimeout(function(){setRange(t);},700);return;}
  if(t.getAttribute('data-num')){setNum(t);return;}
  if(k=t.getAttribute('data-goalsel')){doCard(M.by[k],{type:'task.link',goal:t.value||null}).then(function(r){if(!r.ok)t.value=t.getAttribute('data-v');});return;}
  if(k=t.getAttribute('data-phasesel')){doCard(M.by[k],{type:'task.edit',step:t.value||null}).then(function(r){if(!r.ok)t.value=t.getAttribute('data-v');});return;}
  // A date typed by hand passes through other valid dates, and through none, on the way: no date counts when the field is left.
  if(k=t.getAttribute('data-due')){clearTimeout(dueT[k]);if(t.value)dueT[k]=setTimeout(function(){setDue(k,t);},700);return;}
  if(t.id==='endclose'&&S.ending){S.ending.box=t.checked;render();return;}
  if(t.id==='endevery'&&S.ending){S.ending.every=t.checked;render();return;}
  if(t.id==='bp'){S.bp=t.value;render();return;}
  if(S.modal&&t.closest('#newf')){readModal();render();}
});
document.addEventListener('focusout',function(e){var k=e.target.getAttribute&&e.target.getAttribute('data-due');if(k)setDue(k,e.target);else if(e.target.id==='rfrom'||e.target.id==='rto')setRange(e.target,true);});
document.addEventListener('submit',function(e){e.preventDefault();var v;
  if(e.target.id==='gdf'){saveGoal(goalAt(S.gop));return;}
  if(e.target.id==='endf'){var E=S.ending,ec=E&&M.by[E.key];if(!ec)return;var close=closeBox(E);
    if(E.every){remember[E.kind]=close;store('sq-planner-close',remember);}
    var held=E.kind==='done'&&!E.plain&&doneRuns(ec);closeOne();finishCard(ec,E.kind,close,E.plain||!!(held&&held.why));return;}
  if(e.target.id==='mergef'){var G=S.merging,mc=G&&M.by[G.key],mo=G&&G.other&&M.by[G.other];if(!mo)return;var stays=G.swap?mc:mo,goes=G.swap?mo:mc;
    doCard(goes,{type:'task.merge',into:stays.id}).then(function(r){if(!r.ok)return;if(S.merging===G)S.merging=null;openCard(keyOf(stays));});return;}
  if(e.target.id==='reachf'){var R=S.reaching,rg=R&&goalAt(R.g);if(!rg)return;closeOne();doGoal({type:'goal.reach',id:rg.id,withOpen:true});return;}
  if(e.target.id==='gform'){v=document.getElementById('gin').value.trim();if(!v){S.addg=null;render();return;}
    doGoal({type:'goal.create',text:v,horizon:S.addg}).then(function(r){if(r.ok){S.addg=null;render();}});return;}
  if(e.target.id==='buf'){var i=document.getElementById('bui');v=i.value.trim();if(!v)return;
    var bp=S.bp;act(bp,{type:'chat.ask',text:v}).then(function(r){if(!r.ok||(S.drafts['chat:'+bp]||'').trim()!==v)return;delete S.drafts['chat:'+bp];i.value='';render();});return;}
  if(e.target.id==='newf'){readModal();var m=S.modal,text=m.t.trim();if(!text)return;
    var n={type:'task.create',title:titleOf(text),text:text};if(m.d)n.due=dueOf(m.d);if(m.h){n.difficulty=m.h;n.why='the operator said so';}var g=formGoal(m);if(g)n.goal=g.id;if(m.s&&m.d)n.start=true;
    act(m.p,n).then(function(r){if(!r.ok||S.modal!==m)return;readModal();S.modal=null;if(m.t.trim()!==text)S.draft=m;render();});}
});
// ── keys ──
document.addEventListener('keydown',function(e){var t=e.target;if(!M||!t.closest)return;
  if(e.key==='Escape'){
    if(S.menu){var back=S.menu==='mv'?'[data-act=mv]':'[data-menu="'+S.menu+'"]';S.menu=null;render();var b=document.querySelector(back);if(b)b.focus();}
    else if(S.modal||S.ending||S.merging||S.reaching)closeOne();
    else if(t.id==='f-text'){S.form=null;render();}
    else if(S.gadd!==null){e.preventDefault();GACTS.noaddc();}
    else if(t.id==='pl-q'&&S.q){e.preventDefault();S.q=t.value='';render();}
    else if(S.open||S.gop||S.run||S.planOf||S.logOpen||S.back||S.looseOpen||S.dropOpen)closeOne();
    else if(S.addg){S.addg=null;render();}
    else if(S.butler&&t.closest('.butler')){S.butler=false;render();}
    return;}
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&t.id==='f-text'){e.preventDefault();var s=t.parentNode.querySelector('[data-act=send]');if(s)s.click();return;}
  // A goal is one line.
  if(e.key==='Enter'&&t.id==='gd-text'&&!e.isComposing){e.preventDefault();saveGoal(goalAt(S.gop));return;}
  if((e.key==='Enter'||e.key===' ')&&t.matches('[data-card],[data-openc]:not(a),div[data-openg],[data-goal]')){e.preventDefault();pressed=t;t.click();return;}
  if(S.menu&&(e.key==='ArrowDown'||e.key==='ArrowUp')){var L=[].slice.call(document.querySelectorAll('.menu button')),i=L.indexOf(t);if(L.length){e.preventDefault();L[(i+(e.key==='ArrowDown'?1:L.length-1)+(i<0&&e.key==='ArrowUp'?1:0))%L.length].focus();}return;}
  var dialog=e.key==='Tab'&&(document.querySelector('.modal')||document.querySelector('.drawer'));
  if(dialog){var F=[].slice.call(dialog.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled),select,textarea,[tabindex="0"]')),a=F[0],z=F[F.length-1];
    if(!dialog.contains(t)||(e.shiftKey&&(t===a||t===dialog))){e.preventDefault();(e.shiftKey?z:a).focus();}else if(!e.shiftKey&&t===z){e.preventDefault();a.focus();}}
});

// ── drag and drop ──
function each(q,f){[].forEach.call(document.querySelectorAll(q),f);}
function unmark(q,cls,but){each(q,function(x){if(x!==but)x.classList.remove(cls);});}
function clearMarks(){unmark('.drag','drag');unmark('.over','over');unmark('.no','no');unmark('.drop','drop');unmark('.gdrop','gdrop');}
document.addEventListener('dragstart',function(e){var t=e.target;if(!t.closest||t.closest('textarea,input'))return;
  var c=t.closest('[data-card]'),g=!c&&t.closest('[data-goal]');if(!c&&!g)return;
  var id=c?c.getAttribute('data-card'):g.getAttribute('data-goal');
  e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',id);
  S.drag=c?{card:id}:{goal:id};(c||g).classList.add('drag');});
function endDrag(){if(!S.drag)return;S.drag=null;clearMarks();render();}
document.addEventListener('dragend',endDrag);
document.addEventListener('dragover',function(e){var d=S.drag,t=e.target;if(!d||!t.closest)return;
  var box=t.closest('[data-hz]');
  if(d.goal){var on=t.closest('[data-card]'),fam=[];
    if(on){e.preventDefault();var p=top(M.by[on.getAttribute('data-card')]);[p].concat(kidsOf(M,p)).forEach(function(m){each('[data-card]',function(x){if(x.getAttribute('data-card')===keyOf(m))fam.push(x);});});}
    else if(box){e.preventDefault();fam=[box];}
    each('.gdrop',function(x){if(fam.indexOf(x)<0)x.classList.remove('gdrop');});fam.forEach(function(x){x.classList.add('gdrop');});return;}
  var goal=t.closest('[data-goal]'),col=t.closest('[data-col]');
  unmark('.drop','drop',goal);unmark('.gdrop','gdrop',goal?null:box);unmark('.over','over',col);unmark('.no','no',col);
  if(goal){e.preventDefault();goal.classList.add('drop');return;}
  if(box){e.preventDefault();box.classList.add('gdrop');return;}
  if(!col)return;e.preventDefault();
  var c=M.by[d.card],to=col.getAttribute('data-col');if(columnOf(M,c,V)!==to)col.classList.add(movesOf(c).indexOf(to)>=0?'over':'no');});
document.addEventListener('drop',function(e){var d=S.drag,t=e.target;if(!d||!t.closest)return;e.preventDefault();
  var on=t.closest('[data-card]'),box=t.closest('[data-hz]'),goal=t.closest('[data-goal]'),col=t.closest('[data-col]');endDrag();
  if(d.goal){var g=goalAt(d.goal);
    if(on)doCard(linkable(M.by[on.getAttribute('data-card')]),{type:'task.link',goal:g.id});
    else if(box&&box.getAttribute('data-hz')!==g.horizon)doGoal({type:'goal.edit',id:g.id,horizon:box.getAttribute('data-hz')});
    return;}
  var c=M.by[d.card];
  if(goal){doCard(linkable(c),{type:'task.link',goal:goalAt(goal.getAttribute('data-goal')).id});return;}
  if(box){var h=box.getAttribute('data-hz');doCard(c,{type:'task.due',due:dueOf(h==='day'?'today':h)});return;}
  // A move that is not allowed goes to the door too: its refusal names the ones that are.
  if(col&&columnOf(M,c,V)!==col.getAttribute('data-col'))move(c,col.getAttribute('data-col'));});

take(JSON.parse(document.getElementById('data').textContent));render();readReport();
// Another tab opens a card here by the address: #<project>/t<n>.
var at0=globalThis.location&&location.hash||'';if(/^#[^/]+\/t\d+$/.test(at0))openCard(decodeURIComponent(at0.slice(1)));
`;
