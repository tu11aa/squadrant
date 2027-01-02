// #1269: the markup of the Planner page: cards, drawers, the goals sidebar, dialogs. Every function returns a string
// from the state S and the model M (client.ts, view.ts). Plain text to the build.
import { AUTO_SCRIPT } from "./client-auto.js";
import { GOAL_SCRIPT } from "./client-goal.js";
import { REPORT_SCRIPT } from "./client-report.js";

export const CARD_SCRIPT = String.raw`
var ICONS={
 shield:'<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>',up:'<path d="M6 14l6-6 6 6"/>',down:'<path d="M6 10l6 6 6-6"/>',
 layers:'<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',flag:'<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',home:'<path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-5h4v5"/>',doc:'<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',sys:'<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M9 20h6M12 16v4"/>',
 funnel:'<path d="M4 6h16M7 12h10M10 18h4"/>',plus:'<path d="M12 5v14M5 12h14"/>',x:'<path d="M6 6l12 12M18 6L6 18"/>',
 inbox:'<path d="M4 13l2-8h12l2 8v6H4z"/><path d="M4 13h5l1 2h4l1-2h5"/>',pen:'<path d="M4 20l1-4L16 5l3 3L8 19z"/>',play:'<path d="M7 5l12 7-12 7z"/>',hand:'<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16v.01"/>',check:'<path d="M5 12l5 5 9-10"/>',
 merge:'<path d="M6 4v5a5 5 0 0 0 5 5h7M6 20v-3M15 10l4 4-4 4"/>',
 ticket:'<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/>',
 folder:'<path d="M3 7h6l2 2h10v10H3z"/>',
 hard:'<path d="M5 20v-5M12 20V10M19 20V4"/>',easy:'<path d="M5 20v-5"/><path d="M12 20V10M19 20V4" opacity=".3"/>',
 cap:'<circle cx="12" cy="8" r="3.2"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/>',crew:'<circle cx="9" cy="9" r="3"/><circle cx="17" cy="10" r="2.4"/><path d="M3 19c1-3.5 3.5-5 6-5s5 1.5 6 5M15 15c2.5 0 4.5 1.2 5.5 4"/>',
 pr:'<circle cx="7" cy="6" r="2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M7 8v8M17 16V9a3 3 0 0 0-3-3h-2"/>',clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',roll:'<path d="M20 12a8 8 0 1 1-3-6.2M20 4v5h-5"/>',
 q:'<path d="M5 5h14v10H10l-5 4z"/>',target:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',bell:'<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20h4"/>',chat:'<path d="M4 5h16v11H9l-5 4z"/>',send:'<path d="M4 12l16-7-6 15-3-6z"/>',
 brief:'<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>',report:'<path d="M5 20V10M11 20V4M17 20v-7"/>',proto:'<path d="M4 20l1-4L16 5l3 3L8 19z"/>',live:'<path d="M3 12h4l2-6 4 12 2-6h6"/>',plan:'<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',result:'<path d="M5 12l5 5 9-10"/>',log:'<path d="M6 4h12v17H6zM9 9h6M9 13h6M9 17h3"/>'
};
function ic(n,s){return '<svg width="'+(s||16)+'" height="'+(s||16)+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(ICONS[n]||ICONS.doc)+'</svg>';}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
var PALETTE=['var(--f-plans)','var(--f-work)','var(--f-records)','var(--f-know)','var(--f-tools)','var(--f-short)'];
function colour(p){for(var i=0;i<M.board.projects.length;i++)if(M.board.projects[i].name===p)return PALETTE[i%PALETTE.length];return 'var(--f-unsorted)';}
function hz(g){return HZ.filter(function(h){return h[0]===g.horizon;})[0];}
function grp(){return M.groups.filter(function(g){return g.id===V.group;})[0];}
function names(col){return (COLS.filter(function(k){return k[0]===col;})[0]||[0,'Dropped'])[1];}
function whenName(w){return WHEN.filter(function(x){return x[0]===w;})[0][1];}
// A captain is called what its tab is called.
function holderName(c){return !c.holder?'nobody':c.holder.role==='captain'?'⚓ '+c.project+':'+c.holder.name:c.holder.role+' '+c.holder.name;}
function btn(act,label,o){o=o||{};return '<button type="button" class="btn sm'+(o.pri?' pri':'')+(o.ghost?' ghost':'')+'" data-act="'+act+'"'+(o.c?' data-id="'+esc(keyOf(o.c))+'"':'')+(o.x||'')+'>'+label+'</button>';}
function safeUrl(u){return /^https?:\/\//.test(u)?u:'';}

function bandHtml(c){var L=lamp(c),long=L[0].length>15,at=c.column==='backlog'?0:c.lastActivityAt||c.updatedAt;
 return '<div class="band'+(long?' long':'')+'" style="--c:'+L[1]+'"><span class="st'+(L[2]?' live':'')+'" title="'+L[0]+'"><i></i>'+L[0]+'</span>'+(S.changed[keyOf(c)]?'<span class="dot" title="Changed since you last looked"></span>':'')+'<span class="ago">'+(ended(c)?dayAgo(c.endedAt||c.updatedAt,S.now):at?(long?ago(at,S.now).replace('yesterday','1 d').replace(' days ago',' d').replace(' min',' m'):ago(at,S.now)):'')+'</span></div>';}
/** Every issue the card names; a closed one says so. */
function ticketsHtml(c){return (c.tickets||[]).map(function(t){var x=t.state==='closed';return '<a target="_blank" rel="noreferrer" href="'+esc(t.url)+'" class="b k ticket'+(x?' closed':'')+'" title="Ticket'+(t.state?', '+t.state:'')+': '+esc((t.title?t.title+', ':'')+t.url)+'">'+ic('ticket',12)+esc(t.key)+(x?' closed':'')+'</a>';}).join('');}
/** t79: the state that ends a pill. It may go to a second line, but whole. */
function stateEnd(s){return ' ·&nbsp;'+s.replace(/ /g,'&nbsp;');}
/** The way to its live check, one click from the card; or why there is none. */
function liveB(c,label){var k=c.finished&&c.finished.check||{},old=k.liveCheckOlder,l=c.live,t=ic('live',12)+(old?'older live check':label||'live check')+(l&&l.runs?' · '+l.runs+' runs':''),cls=' class="b k live'+(old?' old':'')+'" title="'+(old?'Commits came after it. ':'')+(l&&l.folder?'Show the folder of its live check in Finder':'Open the report of its live check')+'"';
 if(l)return l.folder?'<a href="#"'+cls+' data-act="reveal" data-id="'+esc(keyOf(c))+'" data-href="'+esc(l.href)+'">'+t+'</a>':'<a target="_blank" rel="noreferrer" href="'+esc(l.href)+'"'+cls+'>'+t+'</a>';
 return k.liveCheck?'<span class="b warn" title="'+esc(k.liveCheck)+' is not there">live check is gone</span>':k.noLiveCheck?'<span class="b" title="'+esc(k.noLiveCheck)+'">no live check</span>':'';}
/** Its box "Finished" is shown: what was checked stands there. */
function finBox(c){return c.finished&&!ended(c)&&!going(c)&&!c.more;}
/** Patrol made this card for a fault: the badge opens it there. */
function faultB(c){return c.fault?'<a href="#" class="b k patrol" data-openf="'+esc(c.fault.id)+'" title="Patrol made this card for the fault '+esc(c.fault.id)+'. Open the fault">'+ic('shield',12)+'Patrol'+(c.fault.attempt>1?' · second attempt':'')+'</a>':'';}
/** t94: its branch starts from the branch of a card whose pull request is not merged. */
function cardBelow(c){var u=c.stack&&!c.stack.squash&&M.by[c.project+'/'+c.stack.on];return u&&!(u.pr&&u.pr.state==='merged')?u:null;}
function stackB(c){var u=cardBelow(c);return u?'<a href="#" class="b k rel" style="--c:var(--f-plans)" data-openc="'+esc(keyOf(u))+'" title="Its branch starts from the one of '+esc(u.id+' '+u.title)+', which is not merged yet. It goes into '+esc(c.stack.into||'the base branch')+' after that one">'+ic('layers',12)+'on '+esc(u.id)+(u.pr&&u.pr.number?' · #'+u.pr.number:'')+'</a>':'';}
function badges(c){var o=faultB(c)+'<span class="b p" style="--c:'+colour(c.project)+'">'+esc(c.project)+'</span>',g=goalOf(M,c),today=M.board.today;
 if(g)o+='<span class="b p" style="--c:'+hz(g)[2]+'" title="Goal '+esc(g.id+': '+g.text)+'">'+ic('target',12)+gnum(g)+esc(g.text.length>19?g.text.slice(0,18)+'…':g.text)+'</span>';
 if(phaseOf(M,c))o+='<span class="stp" title="Its place in the plan of the goal">phase '+phaseOf(M,c)+'</span>';
 if(c.holder)o+='<span class="b" title="'+esc(holderName(c)+(c.holder.sessionId?', session '+c.holder.sessionId:''))+'">'+ic(c.holder.role==='captain'?'cap':'crew',12)+esc(c.holder.role+' · '+(c.holder.model||c.holder.agent).replace(/^claude-/,''))+'</span>';
 if(!ended(c)&&c.due)o+='<span class="b'+(c.due<=today?' warn':'')+'" title="'+c.due+'">'+ic('clock',12)+dueText(c.due,today)+'</span>';
 if(c.rollovers&&!ended(c))o+='<span class="b warn" title="Its due date passed '+c.rollovers+(c.rollovers>1?' times':' time')+'">'+ic('roll',12)+c.rollovers+'</span>';
 o+=ticketsHtml(c);
 if(c.pr){var u=safeUrl(c.pr.url);o+=(u?'<a target="_blank" rel="noreferrer" href="'+esc(u)+'"':'<span')+' class="b k pr '+esc(c.pr.state)+(c.pr.draft?' draft':'')+'">'+ic('pr',12)+(c.pr.number?'#'+c.pr.number:'PR')+' '+(c.pr.draft?'draft':esc(c.pr.state))+(u?'</a>':'</span>');}
 else if(c.worktree){var dir=c.worktree.split('/').pop();o+='<span class="b k wt" title="Worktree: '+esc(c.worktree)+'">'+ic('folder',12)+esc(dir.length>28?dir.slice(0,27)+'…':dir)+'</span>';}
 o+=stackB(c);
 if(!finBox(c))o+=liveB(c);
 if(!c.fixing)o+=reviewB(c);
 if(c.followUp&&c.followUp.goal!==c.goalId){var fg=goalById(M,M.scope[c.project],c.followUp.goal);o+='<span class="b warn" title="Left open by the work of '+esc(fg?fg.id+': '+fg.text:c.followUp.of)+'">'+ic('flag',12)+'follow-up'+(fg?' of '+esc(fg.id):'')+'</span>';}
 else if(c.column==='backlog'&&!c.parent&&/^(captain|crew|session)$/.test(c.createdBy.role)){var by=c.createdBy.task&&M.by[c.project+'/'+c.createdBy.task];o+='<span class="b soft" title="Filed by '+esc(by?holderName(by):'a '+c.createdBy.role)+'">agent idea</span>';}
 if(c.difficulty)o+='<span class="b k '+c.difficulty+'"'+(c.difficultyWhy?' title="'+esc(c.difficultyWhy)+'"':'')+'>'+ic(c.difficulty,12)+c.difficulty+'</span>';
 (c.relatedCards||[]).forEach(function(r){var L=lamp(r);o+='<a href="#" class="b k rel" style="--c:'+L[1]+'" data-openc="'+esc(c.project+'/'+r.id)+'" title="Related card '+esc(r.id+' '+r.title)+': '+L[0]+'">'+esc(r.id+' '+(r.title.length>19?r.title.slice(0,18)+'…':r.title))+stateEnd(L[0])+'</a>';});
 o+=autoMarks(c);
 if(c.facts.indexOf('pr-merged-unreported')>=0)o+='<span class="b warn">PR merged, nobody reported</span>';
 if(c.facts.indexOf('stopping')>=0)o+='<span class="b warn">stopping</span>';
 if(c.facts.indexOf('session-open')>=0)o+='<span class="b warn">session still open</span>';
 if(c.last&&!c.setup){
  if(c.last.state==='not-delivered'&&!ended(c))o+='<span class="b crit" title="'+esc(c.last.reason||'')+'">not delivered</span>';
  else if(c.last.from==='operator'&&!ended(c)){if(c.last.state==='pending')o+='<span class="b soft">on its way</span>';else if(S.now-c.last.at<6e5)o+='<span class="b good">delivered</span>';}
 }
 return '<div class="bd">'+o+'</div>';}
function kidsHtml(c){var L=kidsOf(M,c);if(!L.length)return '';var n={};
 var bar=L.map(function(s){var k=childState(s);n[k]=(n[k]||0)+1;return '<i class="'+k+'" title="'+esc((s.step?'step '+s.step+', ':'')+s.title)+': '+k+'"></i>';}).join('');
 return '<div class="kids">'+ic('crew',13)+'<span>sub-cards '+(n.done||0)+'/'+L.length+'</span><span class="kbar">'+bar+'</span>'+(n.blocked?'<span class="b warn">'+n.blocked+' blocked</span>':'')+(n.review?'<span class="b good">'+n.review+' to review</span>':'')+'</div>';}

/** A draft belongs to what it was written for: an answer to one question is not one to the next. */
function draftKey(f){return f.kind+':'+f.key+(f.asked?':'+f.asked:'');}
function formHtml(c,hint,label){var k=draftKey(S.form);
 return '<textarea id="f-text" data-draft="'+esc(k)+'" aria-label="'+esc(hint)+'" placeholder="'+esc(hint)+'">'+esc(S.drafts[k]||'')+'</textarea><div class="acts" style="margin-top:0">'+btn('send',ic('send',13)+label,{pri:1,c:c})+btn('noform','Cancel',{ghost:1})+'</div>';}
function formHere(kind,c,where){return S.form&&S.form.kind===kind&&S.form.key===keyOf(c)&&S.form.where===where;}
/** The form of a question that is not the open one any more. */
function lateForm(c,where){return formHere('answer',c,where)&&(!c.question||c.question.askedAt!==S.form.asked);}
/** The documents of a plan that waits, opened like a Documents row. */
function planBtns(c){var d=c.planDocs,o='';if(!d)return '';
 [['plan','Plan'],['proto','Prototype']].forEach(function(x){if(d[x[0]])o+='<a class="btn sm" target="_blank" href="'+esc(d[x[0]])+'">'+x[1]+'</a>';});
 return '<div class="acts">'+o+'</div>';}
/** Opens the file of its last review, which has every finding in full. */
function reviewA(c,t,cls){var r=c.review;return r.href?'<a target="_blank" rel="noreferrer" class="'+cls+'" title="Open review '+r.n+' in full" href="'+esc(r.href)+'">'+t+'</a>':'<span class="'+cls+'">'+t+'</span>';}
function reviewB(c){var r=c.review,u=r?r.followUps:0;return r?reviewA(c,ic('doc',12)+'review '+r.n+(u?' · '+u+(u===1?' follow-up':' follow-ups'):''),'b k'+(u?' warn':'')):'';}
/** The first place by its file name; how many more there are. */
function shortPlace(w){var p=w.split(/,\s*(?:also\s+)?/);return p[0].split('/').pop()+(p.length>1?' +'+(p.length-1):'');}
/** The findings that its session works on, or that stopped the card. */
function reviewBox(c,where){var r=c.review,L=where==='board'?r.open.slice(0,3):r.open,rest=r.open.length-L.length,stop=!!c.finishing,told=c.last&&c.last.state==='not-delivered'?' could not be told yet':c.last&&c.last.state==='pending'?' is being told':stop?' was told to explain it and to change nothing':' was told and works on it';
 return '<div class="q bad"><div class="who">'+ic('hand',13)+(stop?'A blocker is still open':'Review '+r.round+' of '+r.of+' sent it back')+'</div><ul class="fnd">'+L.map(function(f){return '<li><span class="b '+(f.level==='blocker'?'crit':'warn')+'">'+f.level+'</span> <b>'+esc(f.id)+'</b> <code title="'+esc(f.where)+'">'+esc(shortPlace(f.where))+'</code><span class="w">'+esc(f.what)+'</span><em>'+(stop?f.tries+(f.tries===1?' try':' tries'):'try '+f.tries+' of '+r.tries)+'</em></li>';}).join('')+(rest?'<li><em>and '+rest+' more</em></li>':'')+'</ul><p class="told">'+esc(holderName(c))+told+' · '+reviewA(c,'review '+r.n+' in full','ln')+'</p>'+(stop?'<p class="keep">Say in its tab: fix it, let this finding pass, or stop.</p>':'')+(c.doneWord?'<p class="keep">'+ic('check',13)+' You said done. Done goes on when this is fixed.</p>':'')+'</div>';}
/** What the session wants, or says. */
function askHtml(c,where){var w=c.waiting,q=c.question,o='';
 if(q){var mine=q.for==='operator';
  o='<div class="q'+(mine?'':' soft')+'"><div class="who">'+ic('q',13)+esc(holderName(c))+(mine?' asks':' asked its captain')+'</div><p>'+esc(q.text)+'</p>'+(q.note?'<p class="typed">Its captain says: '+esc(q.note)+'</p>':'');
  if(formHere('answer',c,where)&&!lateForm(c,where))o+=formHtml(c,'Your answer goes to '+holderName(c),'Send answer');
  else if(mine||where==='drawer')o+=btn('form','Answer',{pri:mine,c:c,x:' data-kind="answer" data-where="'+where+'"'});
  o+='</div>';}
 if(lateForm(c,where))o+='<div class="q soft"><div class="who">'+ic('q',13)+'This question is closed. Your text is still here.</div><textarea id="f-text" data-draft="'+esc(draftKey(S.form))+'" aria-label="Your text">'+esc(S.drafts[draftKey(S.form)]||'')+'</textarea><div class="acts" style="margin-top:0">'+btn('noform','Close',{ghost:1})+'</div></div>';
 if(w&&w.kind==='dialog'){var d=S.dialogs[keyOf(c)],on=d&&d.since===w.since,opts=on?d.options:[],why=c.holder&&c.holder.crewTaskId?on&&d.why:'Its options can be picked only in its tab.';
  o+='<div class="q"><div class="who">'+ic('q',13)+esc(holderName(c))+' has a dialog open</div><p>'+esc(w.text)+'</p>'+(opts.length&&!d.picked?'<p class="typed">Your pick is typed into the dialog in its tab.</p>':'')+(!opts.length&&why?'<p class="typed">'+esc(why)+'</p>':'')+
  '<div class="acts" style="margin-top:0">'+(on&&d.picked?'<span class="b soft">picked: '+esc(d.picked)+'</span>':opts.length?opts.map(function(x,i){return btn('pick',esc(x),{c:c,x:' data-i="'+i+'"'});}).join(''):btn('tab','Go to its tab',{c:c}))+'</div></div>';}
 o+=parkedHtml(c);
 if(w&&w.kind==='plan'&&w.text)o+='<div class="q fin"><div class="who">'+ic('plan',13)+'Plan ready</div><p style="margin:0">'+esc(w.text)+'</p>'+planBtns(c)+'</div>';
 if(finBox(c))o+='<div class="q fin"><div class="who">'+ic('check',13)+(c.finished.for==='operator'?'Finished, waits for your tick':'Finished, its captain looks at it')+'</div><p style="margin:0">'+esc(c.fault&&w&&w.kind==='finished'?w.text:c.finished.note)+'</p>'+checkHtml(c)+'</div>';
 if(c.gate&&!c.finished&&!ended(c))o+='<div class="q soft"><div class="who">'+ic('hand',13)+'Local gate: not yet</div><p>'+esc(c.gate.text)+'</p><p class="told">'+esc(holderName(c))+' was told. The card stays here.</p></div>';
 var fx=c.fixing;
 if(!c.more&&!ended(c)&&c.review&&(fx&&!c.finished&&fx.review||w&&w.kind==='workflow'&&(c.finishing||{steps:[]}).steps.some(function(s){return s.blockers;})))o+=reviewBox(c,where);
 else if(fx&&fx.below&&!c.finished&&!going(c)&&!ended(c))o+='<div class="q soft"><div class="who">'+ic('layers',13)+'Changed below this card</div><p>'+esc(fx.step)+'</p><p class="told">'+esc(holderName(c))+(c.last&&c.last.state==='not-delivered'?' could not be told yet':c.last&&c.last.state==='pending'?' is being told':' was told and takes it in')+'</p>'+(c.doneWord?'<p class="keep">'+ic('check',13)+' You said done. It is done again after this.</p>':'')+'</div>';
 else if(fx&&!c.finished&&!going(c)&&!ended(c))o+='<div class="q bad"><div class="who">'+ic('hand',13)+esc({pre:'Before review stopped',done:'Done stopped',review:'While it waited for you'}[fx.phase]+': '+fx.step)+'</div><p>'+esc(fx.reason)+'</p><p class="told">'+esc(holderName(c))+(c.last&&c.last.state==='not-delivered'?' could not be told yet':c.last&&c.last.state==='pending'?' is being told':' was told and works on it')+' · failure '+fx.n+' of 3</p>'+(c.doneWord?'<p class="keep">'+ic('check',13)+' You said done. Done goes on when this is fixed.</p>':'')+'</div>';
 if(c.gaveUp&&!ended(c))o+='<div class="q bad"><div class="who">'+ic('hand',13)+'Gave up</div><p style="margin:0">'+esc(c.gaveUp.reason)+'</p></div>';
 var op=c.op&&c.op.failed?c.op:null,closing=c.closing&&c.closing.failed;
 if(op||closing)o+='<div class="q bad"><div class="who">'+ic('hand',13)+(op?{reopen:'Resuming',close:'Closing',answer:'Picking',message:'Sending a message',compact:'Compacting'}[op.what]:'Closing')+' failed</div><p style="margin:0">'+esc(op?op.failed:closing)+'</p></div>';
 if(formHere('redo',c,where))o+='<div class="q soft"><div class="who">'+ic('pen',13)+'What should change?</div>'+formHtml(c,'Optional. It goes to '+holderName(c),'Send back')+'</div>';
 if(formHere('revise',c,where))o+='<div class="q soft"><div class="who">'+ic('pen',13)+'What should the plan change?</div>'+formHtml(c,'Your comment goes to '+holderName(c),'Send back')+'</div>';
 return o;}
/** What squadrant found when the work was reported finished. */
function checkHtml(c){var k=c.finished.check,o='';function b(cls,t,tip){o+='<span class="b '+cls+'"'+(tip?' title="'+esc(tip)+'"':'')+'>'+esc(t)+'</span>';}
 if(!k){if(doneRuns(c))b('warn','Its work was not checked');o+=liveB(c);return o?'<div class="bd">'+o+'</div>':'';}
 if(!k.code)b('soft','No code');
 else{if(k.evidence==='green')b('good','Evidence green',k.sha);if(k.ci==='green')b('good','CI green');}
 o+=liveB(c);
 return o?'<div class="bd">'+o+'</div>'+(k.noLiveCheck?'<p class="why">Why no live check: '+esc(k.noLiveCheck)+'</p>':'')+(k.left?'<p class="why">Left in the project\'s own checkout: '+esc(k.left.says)+'. The session says: '+esc(k.left.why)+'</p>':''):'';}
/** What Done would run for this card: its steps, or why they cannot run. Null: Done only marks it done. */
function doneRuns(c){var p=M.board.projects.filter(function(q){return q.name===c.project;})[0]||{},k=c.finished&&c.finished.check;
 if(c.parent||!c.holder||(k&&!k.code))return null;
 if(p.workflowError)return {why:p.workflowError};if(!p.workflow)return null;
 return k?{steps:p.workflow}:{why:c.finished?'Its work was reported finished without a check. Send it back, so that its session reports again.':'Its session has not reported the work finished.'};}
var WHOS={operator:'you',commander:'commander',daemon:'daemon',captain:'captain',crew:'crew',session:'session'};
function stepText(c,s){var as=c.setup.as;
 if(s.key==='saved')return 'Card saved';
 if(s.key==='judge')return 'Judge how hard it is';
 if(s.key==='start')return as==='captain'?(c.stage==='planning'?'Start a captain to plan it':'Start a captain, no plan step'):as==='crew'?'Start a crew'+(c.parent?'':', no plan step'):'Start a captain or a crew';
 return 'Pick up the card';}
/** The steps of a card that is moving, whatever the move: its start, the steps before review, or Done. */
function movingOf(c){
 if(c.setup)return {head:'Start',steps:c.setup.steps.map(function(s){return {name:stepText(c,s),who:s.key==='pickup'&&!c.setup.as?'captain or crew':WHOS[s.who],state:s.state,reason:s.reason};})};
 var r=c.finishing;if(!r)return null;
 var pre=r.phase==='pre',who=c.holder?c.holder.role:'session';
 // The local gate is what let these steps start.
 return {head:pre?'Before review':'Done',steps:(pre?[{name:'Local gate',who:'daemon',state:'ok'}]:[]).concat(r.steps.map(function(s){return {name:s.name,who:s.session?who:'daemon',state:s.state,reason:s.reason};}))};}
/** One piece for every such card: where it goes and how far it is, then each step with its state and who does it. */
function movingHtml(c){var m=movingOf(c);if(!m)return '';
 var n=m.steps.length,i=m.steps.filter(function(s){return s.state==='ok';}).length,f=m.steps.some(function(s){return s.state==='failed';});
 return '<div class="runh">'+m.head+' · '+(f?'stopped at step '+(i+1):i===n?'all through':'step '+(i+1))+' of '+n+'</div><ul class="steps">'+m.steps.map(function(s){
  return '<li class="'+({ok:'ok',running:'run',failed:'fail',waiting:'wait'})[s.state]+'"><i></i><span><b>'+esc(s.name)+'</b><em class="who">'+esc(s.who)+'</em>'+(s.state==='failed'?' '+esc(s.reason||'failed'):'')+'</span></li>';}).join('')+'</ul>'+
  (c.doneWord&&c.finishing?'<p class="keep">'+ic('check',13)+' You said done. Done goes on when these are through.</p>':'');}
function actsHtml(c,where){var a=[],w=c.waiting&&c.waiting.kind,x=' data-where="'+where+'"';
 function form(kind,label,pri){a.push(btn('form',label,{pri:pri,c:c,x:' data-kind="'+kind+'" data-i="'+kind+'"'+x}));}
 function b(act,label,pri){a.push(btn(act,label,{pri:pri,c:c}));}
 var again=c.op&&c.op.failed&&c.op.what!=='answer'&&c.op.what!=='compact'&&!c.setup&&!ended(c);
 if(again)b('retry','Try again',1);
 if(c.setup){if(c.setup.steps.some(function(s){return s.state==='failed';})){b('retry','Try again',1);b('back','Back to backlog');}}
 else if(c.column==='backlog'){if(!c.parent)b('plan','Plan');b('doit','Do it now');}
 else if(w==='plan'){b('approve','Approve plan',1);form('revise','Revise');}
 else if(w==='finished'){b('done','Done',1);form('redo','Redo');b('drop','Drop');}
 else if(w==='workflow'){b('retry','Try again',1);form('redo','Redo');b('plain','Just mark done');}
 else if(w==='parked'){b('retry','Go on with it',1);b('back','Back to backlog');}
 else if(w==='gave-up'){form('redo','Redo',1);b('drop','Drop');}
 else if(w==='lost'){if(!again)b('resume','Resume session',1);}
 else if(going(c)){if(where==='drawer')form('redo','Stop and send back');}
 else if(c.light==='stalled'||(c.light==='failed'&&!ended(c)))b('resume','Wake it up');
 else if(c.column==='dropped')b('reopen','Back to backlog');
 if(c.facts.indexOf('session-open')>=0)b('close','Close session');
 if(where==='drawer'){
  if(!c.setup&&c.holder&&!ended(c)&&c.column!=='backlog'&&['working','needs','starting'].indexOf(c.light)>=0)b('back','Stop');
  var to=movesOf(c);
  if(to.length)a.push('<span class="mv">'+btn('mv','Move to',{x:' aria-haspopup="menu" aria-expanded="'+(S.menu==='mv')+'"'})+(S.menu==='mv'?'<div class="menu" role="menu">'+to.map(function(t){return '<button type="button" role="menuitem" data-moveto="'+t+'" data-id="'+esc(keyOf(c))+'">'+ic(COLS.filter(function(k){return k[0]===t;})[0][2],14)+names(t)+'</button>';}).join('')+(ended(c)?'':'<div class="sep"></div><button type="button" role="menuitem" data-act="merge" data-id="'+esc(keyOf(c))+'">'+ic('merge',14)+'Merge with another card</button><button type="button" role="menuitem" data-act="drop" data-id="'+esc(keyOf(c))+'">'+ic('x',14)+'Drop the card</button>')+'</div>':'')+'</span>');
 }
 return a.length?'<div class="acts">'+a.join('')+'</div>':'';}
function parentLine(c){var p=parentOf(M,c);return p?'<div class="par" data-openc="'+esc(keyOf(p))+'" title="Open the parent card">'+(c.step?'<span class="stp">step '+esc(c.step)+'</span>':'')+'<span>'+esc(p.title)+'</span></div>':'';}
/** The number people use for a card: "t36". */
function num(c){return '<span class="num">'+esc(c.id)+'</span> ';}
function cardHtml(c){var k=keyOf(c),w=c.waiting&&c.waiting.kind,fail=c.setup&&c.setup.steps.some(function(s){return s.state==='failed';}),typing=S.form&&S.form.where==='board'&&S.form.key===k;
 var kids=!V.kids&&!S.goal&&!S.q.trim()?waitingKids(M,c).map(function(s){return '<div data-k="kid:'+esc(keyOf(s))+'"><div class="par" data-openc="'+esc(keyOf(s))+'" style="margin-top:9px" title="Open this child card">'+(s.step?'<span class="stp">step '+esc(s.step)+'</span>':'')+'<span>'+esc(s.title)+'</span></div>'+askHtml(s,'board')+actsHtml(s,'board')+'</div>';}).join(''):'';
 return '<article class="card'+(going(c)?' going'+(w==='workflow'?' fail':''):'')+(c.setup?' pend'+(fail?' fail':''):'')+'" draggable="'+(c.setup||typing?'false':'true')+'" data-card="'+esc(k)+'" data-k="card:'+esc(k)+'" tabindex="0" aria-label="'+esc(c.title)+'">'+bandHtml(c)+'<div class="cb">'+parentLine(c)+'<h3 class="ct">'+num(c)+esc(c.title)+'</h3>'+badges(c)+askHtml(c,'board')+movingHtml(c)+kids+kidsHtml(c)+actsHtml(c,'board')+'</div></article>';}

function colHtml(k){var id=k[0],o={goal:S.goal,fresh:S.fresh,q:S.q.trim()},list=cardsIn(M,id,V,o),solid=list.filter(function(c){return !moving(c);}).length,f=V.colf[id],set=f&&f!=='follow',hid=hiddenWaiting(M,V,o,id);
 var m=S.menu===id?'<div class="menu" role="menu"><small>'+(id==='done'?'Finished':'Due')+'</small>'+WHEN.map(function(w){return '<button type="button" role="menuitem" class="'+((f||'follow')===w[0]?'on':'')+'" data-colf="'+id+'" data-w="'+w[0]+'">'+w[1]+'</button>';}).join('')+(id==='done'?'<div class="sep"></div><button type="button" role="menuitemcheckbox" aria-checked="'+!!V.dropped+'" class="'+(V.dropped?'on':'')+'" data-dropped="1">Dropped cards too</button>'+(typeof remember.done==='boolean'||typeof remember.drop==='boolean'?'<button type="button" role="menuitem" data-act="askagain">Ask about sessions again</button>':''):'')+'</div>':'';
 return '<section class="col'+(id==='waiting'?' w':'')+'" data-col="'+id+'" data-k="col:'+id+'"><div class="col-h">'+ic(k[2],17)+k[1]+'<span class="n">'+solid+'</span><button type="button" class="fb'+(set||(id==='done'&&V.dropped)?' set':'')+'" data-menu="'+id+'" title="Filter this column" aria-label="Filter '+k[1]+'" aria-haspopup="menu" aria-expanded="'+(S.menu===id)+'">'+ic('funnel',15)+'</button>'+m+'</div>'+
 (set?'<div class="col-f"'+(o.goal||o.q?' style="opacity:.55">'+whenName(f)+', paused':'>'+whenName(f)+', kept<button type="button" title="This column keeps its own filter until you clear it" data-colf="'+id+'" data-w="follow" aria-label="Clear the filter of '+k[1]+'">×</button>')+'</div>':'')+
 (hid?'<button type="button" class="hid" data-act="unhide">'+hid+' more '+(hid===1?'waits':'wait')+', hidden by a filter. Show</button>':'')+
 '<div class="col-b" data-k="body:'+id+'">'+(list.map(cardHtml).join('')||'<div class="empty">'+(id==='waiting'?'Nothing waits for you'+(hid?' here':'')+'.':!o.q&&!S.goal&&filterOf(id,V)!=='any'?'Nothing here with this filter.':'No cards.')+'</div>')+'</div></section>';}

var PHASE={through:'finished',running:'in work',ready:'can start',waits:'waits for the phase before it'};
/** The plan of a goal: a mark per phase, and the button that starts the one that is ready. */
function heldHtml(g){return g.phases.map(function(p){return p.held?'<div class="q"><p>'+ic('layers',13)+' '+esc(p.held)+'</p></div>':'';}).join('');}
function phasesHtml(g){if(g.state!=='open'||!g.phases)return '';var go=runsItself(g)?undefined:g.phases.filter(function(p){return p.state==='ready';})[0],n=go?go.cards.filter(function(c){return c.startable;}).length:0;
 return '<div class="phs">'+g.phases.map(function(p){var d=p.cards.filter(function(c){return c.through;}).length;
  return '<span class="ph '+p.state+'" title="Phase '+p.n+', '+(p.held&&p.state==='waits'?'cannot start yet':PHASE[p.state])+': '+esc(p.cards.map(function(c){return c.title+(c.through?' ✓':'');}).join(', '))+'"><b>'+p.n+'</b>'+(p.state==='through'?ic('check',11):'')+(d&&p.state!=='through'?d+'/':'')+p.cards.length+'</span>';}).join('')+'</div>'+heldHtml(g)+
  (go?'<div class="ga"><button type="button" class="btn sm pri" data-gact="start" data-g="'+esc(goalKey(g))+'">'+ic('play',12)+'Start phase '+go.n+' · '+n+(n===1?' card':' cards')+'</button></div>':'');}
/** t57: the three facts about its work, for the operator who marks it reached. */
function whereHtml(g){var w=g.state==='open'&&g.run&&g.run.where;if(!w)return '';
 return '<div class="gw" data-k="where">'+w.rows.map(function(r){return '<span class="b '+({yes:'good',part:'warn',no:'warn'}[r.state]||'')+'" title="'+esc(r.what+': '+r.says+' Looked up '+whenAt(w.at)+'.')+'">'+ic(r.state==='yes'?'check':r.state==='unknown'?'hand':'clock',11)+({Merged:'merged','In a build':'in a build'}[r.what]||'runs here')+' '+(r.state==='unknown'?'?':r.has+'/'+r.of)+'</span>';}).join('')+'</div>';}
/** The newest card automatic mode made for the live check of the whole goal. */
function liveCardOf(g){return linkedTo(M,g).filter(function(c){return c.checksGoal&&c.column!=='dropped';}).sort(function(a,b){return b.createdAt-a.createdAt;})[0];}
/** t67: what a live check of a whole goal found, in its own word and colour. Without a word it was reported before there was one. */
var FOUND={holds:['good','check'],partly:['warn','flag'],'does not hold':['crit','x'],'not made':['soft','hand']};
function foundB(r,pre){var f=FOUND[r]||['soft','hand'];return '<span class="b '+f[0]+'"'+(r?'':' title="It was reported before a live check gave its result. Read what it says"')+'>'+ic(f[1],12)+(pre||'')+esc(r||'no result given')+'</span>';}
/** Of a run report: nothing while the check is not made. */
function liveFound(l){return l.result||l.evidence?foundB(l.result):'';}
/** The field live is on the goal as soon as its live check reported. */
function goalFoundB(g){var l=g.live;return l?foundB(l.result)+(l.old?'<span class="b warn" title="More work came into the goal after it">before the last cards</span>':''):'';}
/** Its report; its card while there is none; and for a goal automatic mode runs, that there is no such check. */
function goalLiveB(g){var c=liveCardOf(g),L=c&&lamp(c);
 return c?c.live?liveB(c,'goal live check'):'<a href="#" class="b k live" data-openc="'+esc(keyOf(c))+'" title="Open the card of its live check">'+ic('live',12)+'goal live check'+stateEnd(c.column==='backlog'&&!c.setup?'Backlog':L[0])+'</a>':g.run?'<span class="b" title="Automatic mode makes it when the other cards are done">no goal live check'+(g.state==='open'?' yet':'')+'</span>':'';}
/** How many follow-ups are open: beside "Mark reached", and still there when it is. */
function followB(g){var n=openFollowUps(M,g).length;return n?'<div class="gw" data-k="fu"><a href="#" class="b warn" data-openg="'+esc(goalKey(g))+'" title="What its work left open. Open the goal to leave, move in or drop them">'+ic('flag',12)+plural(n,'follow-up')+' open</a></div>':'';}
function goalChip(g){var col=hz(g)[2],k=goalKey(g);
 var n=g.linked,d=g.done,done=g.state==='reached',late=g.leftOver,on=S.goal&&goalKey(S.goal)===k,all=!done&&g.allDone;
 function ga(act,label,pri){return '<button type="button" class="btn sm'+(pri?' pri':'')+'" data-gact="'+act+'" data-g="'+esc(k)+'">'+label+'</button>';}
 var acts=late?(all?ga('reach','Mark reached',1):'')+ga('carry','Carry over',!all)+ga('letgo','Let go')+(all?'':ga('reach','Mark reached')):all?ga('reach','Mark reached',1):'';
 return '<div class="goal'+(on?' on':'')+(late?' late':'')+(done?' done':'')+'" style="--c:'+col+'" data-goal="'+esc(k)+'" data-k="goal:'+esc(k)+'" draggable="'+!done+'" tabindex="0" role="button" aria-pressed="'+!!on+'" title="Click to show only its cards. Drag a card here, or drag this goal onto a card or another period."><b>'+(done?ic('check',13):'')+'<span>'+gnum(g)+esc(g.text)+'</span></b><button type="button" class="gx" data-openg="'+esc(k)+'" aria-label="Open goal '+esc(g.id)+'" title="Open it: text, dates, cards, history">'+ic('pen',13)+'</button><div class="gm">'+(goalDirty(g)?'<span class="b warn">not saved</span>':'')+goalMark(g)+'<span class="gbar"><i style="width:'+(n?Math.round(d/n*100):0)+'%"></i></span><span>'+(n?d+'/'+n+' cards':'no cards yet')+'</span><span>'+(done?'reached':goalLeft(g))+'</span>'+(g.carried?'<span class="b warn">'+ic('roll',11)+g.carried+'</span>':'')+'</div>'+
 (!late&&!done&&!n?'<div class="ga"><button type="button" class="btn sm" data-gact="plan" data-g="'+esc(k)+'" title="Creates a card in Planning for this goal. A captain writes the plan in phases.">Plan this goal</button></div>':'')+(!done&&g.run&&g.run.waitsUntil?'<div class="gm" title="Say go in Settings, to the commander or on the command line">Safer plan at '+hhmm(g.run.waitsUntil)+' without your go</div>':'')+phasesHtml(g)+whereHtml(g)+(goalLiveB(g)?'<div class="gw lv" data-k="live">'+goalLiveB(g)+goalFoundB(g)+'</div>':'')+followB(g)+
 (acts?'<div class="ga">'+acts+'</div>':'')+'</div>';}
function goalsHtml(){
 if(V.fold)return '<aside class="goals fold" data-k="goals:fold" aria-label="Goals"><button type="button" class="btn sm ghost" data-gact="fold" title="Show goals" aria-label="Show goals">»</button>'+HZ.map(function(h){var n=goalsIn(M,V.group,h[0]).length;return '<button type="button" class="rail" style="--c:'+h[2]+'" data-gact="fold" title="'+h[1]+': '+n+(n===1?' goal':' goals')+'"><i></i>'+n+'</button>';}).join('')+'<button type="button" class="btn sm ghost" data-gact="back" title="Goal history" aria-label="Goal history">'+ic('clock',15)+'</button></aside>';
 return '<aside class="goals" data-k="goals:open" aria-label="Goals"><div class="gs-h">'+ic('target',16)+'<b>Goals</b><button type="button" class="btn sm ghost" data-gact="back" title="Every goal, with what happened to it">'+ic('clock',13)+'History</button><button type="button" class="btn sm ghost" style="margin-left:0" data-gact="fold" title="Hide goals" aria-label="Hide goals">«</button></div>'+HZ.map(function(h){var L=goalsIn(M,V.group,h[0]);
 return '<section class="gg" data-hz="'+h[0]+'" data-k="hz:'+h[0]+'" title="Drop a card on this box to make it due '+(h[0]==='day'?'today':h[1].toLowerCase())+'. Drop it on a goal to link it." style="--c:'+h[2]+'"><div class="gg-h"><i></i>'+h[1]+'<span class="lbl">'+L.length+'</span><span class="r"><button type="button" class="btn sm" data-gact="add" data-g="'+h[0]+'" aria-label="Add a goal for '+h[1]+'">'+ic('plus',13)+'Goal</button></span></div><div class="gl">'+L.map(goalChip).join('')+(S.addg===h[0]?'<form class="goal" id="gform" style="--c:'+h[2]+'"><input id="gin" aria-label="New goal" autocomplete="off" placeholder="What do you want to reach?" style="width:100%;box-sizing:border-box;border:0;background:none;outline:0;font:650 13.5px var(--round)"><div class="gm">Enter saves. Drag cards onto it afterwards.</div></form>':'')+(!L.length&&S.addg!==h[0]?'<span class="lbl">No goal yet.</span>':'')+'</div></section>';}).join('')+'</aside>';}
function goalSel(c){var g=goalOf(M,c);
 if(c.stage==='done')return g?'<span class="b p" style="--c:'+hz(g)[2]+'">'+ic('target',12)+gnum(g)+esc(g.text)+'</span>'+openGoalBtn(g):'<span class="lbl">No goal</span>';
 if(c.parent)return g?'<span class="b p" style="--c:'+hz(g)[2]+'">'+ic('target',12)+gnum(g)+esc(g.text)+'</span> <span class="lbl">from its parent</span>'+openGoalBtn(g):'<span class="lbl">none, its parent has no goal</span>';
 return '<select id="d-goal" data-goalsel="'+esc(keyOf(c))+'" data-v="'+(g?esc(g.id):'')+'" aria-label="Goal of this card">'+goalOpts(M.scope[c.project],g)+'</select>'+openGoalBtn(g);}
function openGoalBtn(g){return g?' <button type="button" class="btn sm" data-openg="'+esc(goalKey(g))+'">Open '+esc(g.id)+'</button>':'';}
/** The place of the card in the plan of its goal: every phase there is, and one more. */
function phaseOpts(g,at){var L=g.phases||[],o='<option value="">Not in the plan</option>',i;
 for(i=1;i<=Math.max(L.length?L[L.length-1].n+1:1,at);i++)o+='<option value="'+i+'"'+(i===at?' selected':'')+'>Phase '+i+'</option>';
 return o;}
function phaseRow(c){var g=goalOf(M,c),at=phaseOf(M,c);
 if(!g||g.state!=='open'||c.parent||ended(c))return '';
 return '<dt>Phase</dt><dd><select id="d-phase" data-phasesel="'+esc(keyOf(c))+'" data-v="'+(at||'')+'" aria-label="Phase of this card in the plan of its goal">'+phaseOpts(g,at)+'</select></dd>';}
/** "No goal", then the open goals by period; g is the picked one, listed even when it is reached. */
function goalOpts(scope,g){return '<option value="">No goal</option>'+HZ.map(function(h){var L=goalsIn(M,scope,h[0]).filter(function(x){return x.state==='open'||g===x;});return L.length?'<optgroup label="'+h[1]+'">'+L.map(function(x){return '<option value="'+esc(x.id)+'"'+(g===x?' selected':'')+'>'+esc(x.id+' · '+x.text)+'</option>';}).join('')+'</optgroup>':'';}).join('');}
/** The goal picked in the form, while it is open and in the group of the chosen project. m.g is its goal key: ids are numbered per group. */
function formGoal(m){return M.board.goals.filter(function(g){return g.scope+'/'+g.id===m.g&&g.scope===M.scope[m.p]&&g.state==='open';})[0];}
function goalField(m){var scope=M.scope[m.p],g=formGoal(m);
 if(!M.board.goals.some(function(x){return x.scope===scope&&x.state==='open';}))return '';
 return '<label class="f" data-k="goal"><span>Goal <small>optional</small></span><select id="ng" data-v="'+(g?esc(g.id):'')+'">'+goalOpts(scope,g)+'</select></label>';}

function side(label,title,body,k){return '<div class="scrim" data-close="1" data-k="scrim"><aside class="drawer'+(S.anim>S.now?' anim':'')+'" role="dialog" aria-modal="true" tabindex="-1" aria-label="'+esc(label)+'" data-k="'+esc(k)+'" style="position:relative">'+drawerEdge(480)+'<button type="button" class="x" data-close="1" data-k="x" aria-label="Close">'+ic('x',18)+'</button>'+title+body+'</aside></div>';}
function linksRow(c){var L=(c.links||[]).filter(function(l){return safeUrl(l.url)&&!(c.tickets||[]).some(function(t){return l.url.indexOf(t.url)===0;})&&!(c.pr&&c.pr.url===l.url);});
 return L.length?'<dt>Links</dt><dd>'+L.map(function(l){return '<a target="_blank" rel="noreferrer" href="'+esc(l.url)+'">'+esc(l.title||l.url)+'</a>';}).join('<br>')+'</dd>':'';}
/** The way back to the card or goal this one was opened from. */
function crumb(){var b=S.stack[S.stack.length-1],g=b&&b.goal&&goalAt(b.goal),c=b&&b.key&&M.by[b.key];return g||c?'<a class="crumb" href="#" data-close="1">‹ Back to '+esc(g?g.id+' '+g.text:c.title)+'</a>':'';}
function drawerHtml(c){var L=lamp(c),k=keyOf(c),full=S.full[k],kids=kidsOf(M,c),gone=goneOf(M,c),subs=kids.length+gone.length,docs=full?full.docs:[],tab=S.tab==='subs'&&!subs?'docs':S.tab;
 var text=full?full.task.text.trim():'';if(text.indexOf(c.title)===0&&/^(\n|$)/.test(text.slice(c.title.length)))text=text.slice(c.title.length).trim();var long=text.length>700&&!S.whole;
 var tabs=(subs?[['subs','Sub-cards '+subs]]:[]).concat([['docs','Documents '+docs.length],['msgs','Messages'],['hist','History']]);
 var body=tab==='subs'?kidsBody(kids,gone):!full?'':tab==='docs'?docsBody(docs,c):tab==='msgs'?msgsBody(full):histBody(full);
 return side(c.title,crumb()+'<h2>'+esc(c.title)+'</h2>'+badges(c),
  (text?'<p class="desc">'+esc(long?text.slice(0,600)+'…':text)+(long?' <a href="#" data-act="whole">Show all</a>':'')+'</p>':'')+movingHtml(c)+askHtml(c,'drawer')+actsHtml(c,'drawer')+decidedHtml(c)+
  '<dl class="rows"><dt>Session</dt><dd><span class="b p" style="--c:'+L[1]+'">'+L[0]+'</span> '+(c.holder?esc(holderName(c)+', '+(c.holder.model||c.holder.agent)):'nobody holds this card')+'</dd>'+
  (c.holder&&c.holder.sessionId?'<dt>Session id</dt><dd><span class="mono">'+esc(c.holder.sessionId)+'</span> '+btn('copy','Copy',{c:c})+'</dd>':'')+
  (c.holder?'<dt>Open it</dt><dd>'+btn('tab','Go to its tab',{c:c})+(c.light==='closed'&&!c.setup&&!ended(c)&&!(c.waiting&&c.waiting.kind==='lost')?' '+btn('resume','Resume session',{pri:1,c:c}):'')+'</dd>':'')+
  (parentOf(M,c)?'<dt>Part of</dt><dd><a href="#" data-openc="'+esc(keyOf(parentOf(M,c)))+'">'+esc(parentOf(M,c).title)+'</a>'+(c.step?', step '+esc(c.step):'')+'</dd>':'')+
  (c.mergedInto?'<dt>Merged into</dt><dd><a href="#" data-openc="'+esc(c.project+'/'+c.mergedInto)+'">'+esc(c.mergedInto+(M.by[c.project+'/'+c.mergedInto]?' '+M.by[c.project+'/'+c.mergedInto].title:''))+'</a></dd>':'')+
  (c.tickets?'<dt>'+(c.tickets.length>1?'Tickets':'Ticket')+'</dt><dd>'+c.tickets.map(function(t){return '<a target="_blank" rel="noreferrer" href="'+esc(t.url)+'">'+esc(t.title?t.key+' '+t.title:t.url)+'</a>'+(t.state?' <span class="lbl">'+t.state+'</span>':'');}).join('<br>')+'</dd>':'')+
  (c.pr?'<dt>PR</dt><dd>'+(safeUrl(c.pr.url)?'<a target="_blank" rel="noreferrer" href="'+esc(c.pr.url)+'">'+esc(c.pr.url)+'</a>':esc(c.pr.url))+'</dd>':c.worktree?'<dt>Worktree</dt><dd><span class="mono">'+esc(c.worktree)+'</span> '+btn('copywt','Copy',{c:c})+'</dd>':'')+
  (cardBelow(c)?'<dt>Builds on</dt><dd><a href="#" data-openc="'+esc(c.project+'/'+c.stack.on)+'">'+esc(c.stack.on+' '+cardBelow(c).title)+'</a>, not merged yet. It goes into '+esc(c.stack.into||'the base branch')+' after that one.</dd>':'')+
  linksRow(c)+'<dt>Goal</dt><dd>'+goalSel(c)+'</dd>'+phaseRow(c)+(c.plan&&c.plan.skipped?'<dt>Plan</dt><dd>Builds without one: '+esc(c.plan.skipped)+'</dd>':'')+(c.tells?'<dt>Session is told</dt><dd>'+esc(c.tells)+'</dd>':'')+(c.plan&&c.plan.handoff?'<dt>Handoff</dt><dd>'+esc(c.plan.handoff)+'</dd>':'')+
  '<dt>Due</dt><dd>'+(c.due?dueText(c.due,M.board.today)+(c.rollovers?', moved on '+c.rollovers+(c.rollovers>1?' times':' time'):''):'no date')+(ended(c)?'':' <input type="date" id="d-due" data-due="'+esc(k)+'" data-v="'+(c.due||'')+'" value="'+(c.due||'')+'" aria-label="Due date">')+'</dd><dt>Card</dt><dd class="mono">'+esc(c.id)+'</dd></dl>'+
  '<div class="tabs" role="tablist">'+tabs.map(function(t){return '<button type="button" role="tab" aria-selected="'+(tab===t[0])+'" class="'+(tab===t[0]?'on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</button>';}).join('')+'</div><div data-k="tab:'+tab+'">'+body+'</div>','card:'+k);}
function subRow(s){return '<div class="sub" data-openc="'+esc(keyOf(s))+'" data-k="sub:'+esc(keyOf(s))+'" tabindex="0">'+bandHtml(s)+'<div class="cb"><h3 class="ct">'+(s.step?'<span class="stp">step '+esc(s.step)+'</span> ':'')+num(s)+esc(s.title)+'</h3>'+badges(s)+askHtml(s,'sub')+movingHtml(s)+actsHtml(s,'sub')+'</div></div>';}
function kidsBody(kids,gone){var ph={},order=[];kids.forEach(function(s){var k=s.step?s.step.split('.')[0]:'';if(!ph[k]){ph[k]=[];order.push(k);}ph[k].push(s);});
 return order.map(function(k){var L=ph[k],d=L.filter(function(s){return s.column==='done';}).length;return '<div class="gsec">'+(k?'Phase '+esc(k):'Without a step')+' · '+d+'/'+L.length+' done'+(k&&L.length>1?' · in parallel':'')+'</div>'+L.map(subRow).join('');}).join('')+(gone.length?'<div class="gsec">Dropped · '+gone.length+'</div>'+gone.map(subRow).join(''):'');}
var DOCK={brief:['Brief','var(--f-work)','brief'],plan:['Plan','var(--f-plans)','plan'],spec:['Spec','var(--f-plans)','plan'],report:['Report','var(--f-work)','report'],proto:['Prototype','var(--f-plans)','proto'],'live-check':['Live check','var(--f-short)','live'],result:['Result','var(--f-records)','result'],log:['Session log','var(--f-unsorted)','log']};
function docsBody(docs,c){return docs.map(function(d){var k=DOCK[d.kind]||[d.kind.charAt(0).toUpperCase()+d.kind.slice(1),'var(--f-unsorted)','doc'],t=d.folder?'button':d.href?'a':'div';
 return '<'+t+' class="item"'+(d.folder?' type="button" title="Open in Finder" data-act="reveal" data-id="'+esc(keyOf(c))+'" data-href="'+esc(d.href)+'"':d.href?' target="_blank" rel="noreferrer" href="'+esc(d.href)+'"':'')+'><span class="ic" style="--c:'+k[1]+'">'+ic(k[2],17)+'</span><div><b>'+esc(d.title)+'</b><span>'+esc(k[0])+'</span></div><time>'+(d.at?ago(d.at,S.now):'')+'</time></'+t+'>';}).join('')||'<p class="lbl">Nothing attached yet.</p>';}
function who(by){return by.via==='automatic'?'automatic mode':by.via==='patrol'?'patrol':{operator:'you',commander:'the commander',daemon:'squadrant',captain:'the captain',crew:'the crew',session:'a session'}[by.role]||by.role;}
function msgsBody(full){var t=full.task,h=t.holder?holderName(t):'the session';
 var L=t.messages.map(function(m){return {at:m.at,who:m.from==='operator'?'you':m.from==='daemon'?'squadrant':m.from,text:m.text,state:m.state,reason:m.reason};});
 full.events.forEach(function(e){
  if(/^(question\.asked|plan\.ready|report\.)/.test(e.kind))L.push({at:e.at,who:h,text:e.text});
  else if(e.kind==='question.answered'&&!(e.by.role==='operator'&&e.by.via!=='tab'))L.push({at:e.at,who:who(e.by),text:e.text});
 });
 return L.sort(function(a,b){return a.at-b.at;}).map(function(m){return '<div class="msg"><div class="h"><b>'+esc(m.who)+'</b><span>'+ago(m.at,S.now)+'</span>'+(m.state?'<span'+(m.state==='not-delivered'?' class="crit"':'')+'>'+({pending:'on its way',delivered:'delivered','not-delivered':'not delivered'+(m.reason?': '+esc(m.reason):'')})[m.state]+'</span>':'')+'</div><p>'+esc(m.text)+'</p></div>';}).join('')||'<p class="lbl">No session has worked on this card yet.</p>';}
var VIA={board:'on the board',tab:'in its tab',cli:'in the terminal',commander:'through the commander'};
function histBody(full){return full.events.slice().reverse().map(function(e){return '<div class="msg"><div class="h"><b>'+esc(who(e.by))+'</b><span>'+ago(e.at,S.now)+'</span>'+(e.by.role==='operator'&&VIA[e.by.via]?'<span>'+VIA[e.by.via]+'</span>':'')+'</div><p>'+esc(e.text)+'</p></div>';}).join('');}

var NICON={ask:['q','var(--warn-text)'],plan:['plan','var(--f-plans)'],done:['check','var(--good-text)'],error:['hand','var(--crit)'],info:['bell','var(--f-unsorted)']};
function seg(items,on,attr){return '<div class="seg" role="group">'+items.map(function(f){return '<button type="button" class="'+(on===f[0]?'on':'')+'" aria-pressed="'+(on===f[0])+'" data-'+attr+'="'+f[0]+'">'+f[1]+'</button>';}).join('')+'</div>';}
function logHtml(){var list=notes(M).filter(function(x){return S.logf==='all'||x.kind===S.logf||(S.logf==='ask'&&x.kind==='plan');});
 return side('Notifications','<h2>Notifications</h2><div class="dh">'+seg([['all','All'],['ask','Need you'],['done','Finished'],['error','Problems']],S.logf,'logf')+'</div>',
 list.slice(0,300).map(function(x){var k=NICON[x.kind],c=x.card&&M.by[x.card],g=!c&&x.goal&&goalById(M,M.scope[x.project],x.goal);return '<div class="item'+(isNews(x,S.logSeen)?' un':'')+'"'+(c?' tabindex="0" data-openc="'+esc(x.card)+'"':g?' tabindex="0" data-openg="'+esc(goalKey(g))+'"':'')+'><span class="ic" style="--c:'+k[1]+'">'+ic(k[0],17)+'</span><div><b>'+esc(x.text.length>180?x.text.slice(0,179)+'…':x.text)+'</b><span><span class="b p" style="--c:'+colour(x.project)+'">'+esc(x.project)+'</span> '+(c?esc(c.title):g?gnum(g)+esc(g.text):'')+(x.mine?(c||g?', ':'')+'by you':'')+'</span></div><time>'+ago(x.at,S.now)+'</time></div>';}).join('')||'<p class="lbl">Nothing of this kind.</p>','log');}
function histHtml(){var lim=S.hf==='all'?0:S.now-Number(S.hf)*864e5,G=M.board.goals.filter(function(g){return g.scope===V.group&&lastOf(g)>=lim;}).sort(function(a,b){return lastOf(b)-lastOf(a);});
 var D=M.board.tasks.filter(function(c){return !c.parent&&c.column==='done'&&!going(c)&&M.scope[c.project]===V.group&&(c.endedAt||c.updatedAt)>=lim;}).sort(function(a,b){return (b.endedAt||0)-(a.endedAt||0);});
 function lastOf(g){return g.history.length?g.history[g.history.length-1].at:g.createdAt;}
 function row(g){return '<div class="item"><span class="ic" style="--c:'+hz(g)[2]+'">'+ic(g.state==='reached'?'check':'target',17)+'</span><div><b><a href="#" data-openg="'+esc(goalKey(g))+'">'+gnum(g)+esc(g.text)+'</a></b><span>'+hz(g)[1]+(g.linked?', '+g.done+'/'+g.linked+' cards':'')+(g.carried?', carried over '+g.carried+' time'+(g.carried>1?'s':''):'')+'</span></div><time>'+g.state.replace('-',' ')+'</time>'+(g.state==='open'?'':'<button type="button" class="btn sm" data-gact="reopen" data-g="'+esc(goalKey(g))+'">Reopen</button>')+'</div><div class="gev">'+g.history.slice().reverse().map(function(e){return '<div><span>'+ago(e.at,S.now)+'</span>'+esc(e.text)+(e.by.role==='operator'?', by you':e.by.role==='commander'?', by the commander':'')+'</div>';}).join('')+'</div>';}
 function sec(name,L){return L.length?'<div class="gsec">'+name+' · '+L.length+'</div>'+L.map(row).join(''):'';}
 var body=S.btab==='cards'?D.map(function(c){var g=goalOf(M,c);return '<div class="item" tabindex="0" data-openc="'+esc(keyOf(c))+'"><span class="ic" style="--c:var(--good-text)">'+ic('check',17)+'</span><div><b>'+esc(c.title)+'</b><span><span class="b p" style="--c:'+colour(c.project)+'">'+esc(c.project)+'</span> '+(g?esc(g.id+' '+g.text):'no goal')+'</span></div><time>'+dayAgo(c.endedAt||c.updatedAt,S.now)+'</time></div>';}).join('')
  :sec('Open',G.filter(function(g){return g.state==='open';}))+sec('Reached',G.filter(function(g){return g.state==='reached';}))+sec('Let go or deleted',G.filter(function(g){return g.state==='let-go'||g.state==='deleted';}));
 return side('Goal history','<h2>Goal history</h2>','<div class="tabs" role="tablist"><button type="button" role="tab" class="'+(S.btab!=='cards'?'on':'')+'" data-btab="goals">Goals '+G.length+'</button><button type="button" role="tab" class="'+(S.btab==='cards'?'on':'')+'" data-btab="cards">Done cards '+D.length+'</button></div><div class="dh"><span class="lbl">Changed</span>'+seg([['all','Any time'],['7','Last 7 days'],['30','Last 30 days']],S.hf,'hf')+'</div>'+(body||'<p class="lbl">Nothing in this period.</p>'),'history');}
function droppedIn(){return M.board.tasks.filter(function(c){return c.column==='dropped'&&M.scope[c.project]===V.group;}).sort(function(a,b){return (b.endedAt||0)-(a.endedAt||0);});}
function droppedHtml(){return side('Dropped cards','<h2>Dropped cards</h2>',droppedIn().map(function(c){var k=keyOf(c),p=parentOf(M,c);return '<div class="item" tabindex="0" data-openc="'+esc(k)+'" data-k="dropped:'+esc(k)+'"><span class="ic" style="--c:var(--f-unsorted)">'+ic('x',17)+'</span><div><b>'+num(c)+esc(c.title)+'</b><span><span class="b p" style="--c:'+colour(c.project)+'">'+esc(c.project)+'</span> '+(p?'part of '+esc(p.title)+', ':'')+(c.mergedInto?'merged into '+esc(c.mergedInto)+' ':'dropped ')+dayAgo(c.endedAt||c.updatedAt,S.now)+'</span></div>'+btn('reopen','Back to backlog',{c:c})+'</div>';}).join('')||'<p class="lbl">No card is dropped.</p>','dropped');}
function looseIn(){return M.board.loose.filter(function(x){return M.scope[x.project]===V.group;});}
function looseHtml(){return side('Sessions without a card','<h2>Sessions without a card</h2>','<p class="desc">These sessions run in your projects but hold no card. Nothing is created until you say so.</p>'+
 (looseIn().map(function(x){var L=lamp({light:x.light});return '<div class="sub" style="cursor:default" data-k="loose:'+esc(x.sessionId)+'"><div class="band" style="--c:'+L[1]+'"><span class="st'+(L[2]?' live':'')+'"><i></i>'+L[0]+'</span><span class="ago">'+(x.since?'since '+ago(x.since,S.now):'')+'</span></div><div class="cb"><h3 class="ct">'+esc(x.name)+'</h3><div class="bd"><span class="b p" style="--c:'+colour(x.project)+'">'+esc(x.project)+'</span><span class="b">'+esc(x.agent)+'</span></div><p style="margin:8px 0 0;color:var(--ink2);font-size:13px;overflow-wrap:anywhere">'+esc(x.cwd)+'</p><p class="mono" style="margin:6px 0 0;color:var(--ink3)">'+esc(x.sessionId)+'</p><div class="acts"><button type="button" class="btn sm pri" data-act="mkcard" data-p="'+esc(x.project)+'" data-s="'+esc(x.sessionId)+'">Make a card</button><button type="button" class="btn sm" data-act="dismiss" data-p="'+esc(x.project)+'" data-s="'+esc(x.sessionId)+'">Dismiss</button></div></div></div>';}).join('')||'<p class="lbl">Every session holds a card.</p>'),'loose');}

function opt(v,label,on){return '<option value="'+esc(v)+'"'+(v===on?' selected':'')+'>'+esc(label)+'</option>';}
function butlerUp(p){var x=M.board.projects.filter(function(q){return q.name===p;})[0];return !!x&&['none','closed','failed'].indexOf(x.commander)<0;}
/** Ticked for done when every session is at rest and its work is saved; the operator's own tick stands. */
function closeBox(E){if(E.box!==null)return E.box;return E.kind==='done'&&endsWith(M.by[E.key],E.kind).every(function(s){return !working(s)&&E.why[keyOf(s)]==='';});}
function endHtml(){var E=S.ending,c=M.by[E.key],L=endsWith(c,E.kind),n=L.length,crews=L.filter(function(s){return s.holder.role==='crew';}).length,who=L.filter(function(s){return s.holder.role!=='crew';}).map(function(s){return 'the '+s.holder.role;}),done=E.kind==='done';
  if(crews)who.push(who.length||crews>1?crews+(crews>1?' crews':' crew'):'the crew');
  var notes=[],checking=false,runs=done&&!E.plain?doneRuns(c):null,steps=runs&&runs.steps;
  L.forEach(function(s){var w=E.why[keyOf(s)];if(working(s))notes.push(holderName(s)+' is still working.');if(w)notes.push(holderName(s)+': '+w);else if(w===undefined)checking=true;});
  if(checking)notes.push('Checking for unsaved work…');
  var on=closeBox(E),title=(done?'Mark "'+c.title+'" done?':'Drop "'+c.title+'"?');
  return '<div class="scrim" data-close="1" data-k="ending"><form class="modal" id="endf" role="dialog" aria-modal="true" aria-label="'+esc(title)+'"><h2>'+esc(title)+'</h2>'+
  (steps?'<p>First '+(steps.length>1?'these steps run':'this step runs')+'. The card is done when '+(steps.length>1?'they are':'it is')+' through.</p><ol class="runs">'+steps.map(function(s){return '<li>'+esc(s)+'</li>';}).join('')+'</ol>':runs?'<p>The Done workflow cannot run. '+esc(runs.why)+'</p>':'')+
  (n?'<p>'+n+(n>1?' sessions are':' session is')+' open: '+esc(who.join(' and '))+'.</p>':'')+
  notes.map(function(x){return '<p class="lbl">'+esc(x)+'</p>';}).join('')+
  (n?'<label class="chk"><input type="checkbox" id="endclose" data-v="'+(on?1:'')+'"'+(on?' checked':'')+'><span><b>Close '+(n>1?'them':'it')+'</b><small>'+(n>1?'Each':'It')+' can be resumed later.</small></span></label>'+
  '<label class="chk"><input type="checkbox" id="endevery" data-v="'+(E.every?1:'')+'"'+(E.every?' checked':'')+'><span><b>Do this every time</b></span></label>':'')+
  '<div class="foot"><button type="button" class="btn ghost" data-close="1" data-k="cancel">Cancel</button>'+(steps?btn('endplain','Just mark done',{ghost:1}):'')+'<button class="btn pri" id="endgo">'+(steps?'Run and finish':runs?'Just mark done':done?'Mark done':'Drop')+'</button></div></form></div>';}
/** Two cards about the same thing become one: which one stays, and what it gets. */
function mergeHtml(){var G=S.merging,c=M.by[G.key],o=G.other&&M.by[G.other],stays=G.swap?c:o,goes=G.swap?o:c,L=mergeable(M,c,G.q),title='Merge "'+c.title+'" with another card',gets=o?mergeGets(M,goes,stays):[];
 return '<div class="scrim" data-close="1" data-k="merging"><form class="modal" id="mergef" role="dialog" aria-modal="true" aria-label="'+esc(title)+'"><h2>'+esc(title)+'</h2>'+
  (o?'<div class="mg"><div class="mgc"><small>Stays</small><b>'+num(stays)+esc(stays.title)+'</b>'+badges(stays)+'</div><button type="button" class="btn sm" data-act="mergeswap" title="The other one stays">'+ic('roll',13)+'Swap</button><div class="mgc go"><small>Goes into it</small><b>'+num(goes)+esc(goes.title)+'</b>'+badges(goes)+'</div></div>'+
   '<p>'+esc(stays.id)+' gets '+esc(gets.length>1?gets.slice(0,-1).join(', ')+' and '+gets[gets.length-1]:gets[0])+'.</p><p class="lbl">'+esc(goes.id)+' is dropped. Its record stays as it is, and it can be brought back.'+(goes.holder&&['none','closed','failed'].indexOf(goes.light)<0?' Its session is closed; branch and worktree stay.':'')+'</p>'
  :'<input id="mq" type="search" class="search" data-v="'+esc(G.q)+'" value="'+esc(G.q)+'" placeholder="Search by number or title" aria-label="Search cards" autocomplete="off"><div class="mgl">'+(L.map(function(x){var t=sameTicket(c,x);return '<button type="button" class="mgr" data-k="mg:'+esc(keyOf(x))+'" data-act="mergepick" data-id="'+esc(keyOf(x))+'"><span>'+num(x)+esc(x.title)+'</span><em>'+(t?'<span class="b k ticket">'+ic('ticket',12)+'same ticket '+esc(t)+'</span>':'')+esc(names(x.column))+'</em></button>';}).join('')||'<p class="lbl">No open card matches.</p>')+'</div>')+
  '<div class="foot"><button type="button" class="btn ghost" data-close="1" data-k="cancel">Cancel</button>'+(o?btn('mergeback','Pick another',{ghost:1})+'<button class="btn pri" id="mergego">Merge</button>':'')+'</div></form></div>';}
/** The daemon held "Mark reached" back: what is still open, and the operator's second word. */
function reachHtml(){var R=S.reaching,title='Mark '+goalAt(R.g).id+' "'+goalAt(R.g).text+'" reached?';
 return '<div class="scrim" data-close="1" data-k="reaching"><form class="modal" id="reachf" role="dialog" aria-modal="true" aria-label="'+esc(title)+'"><h2>'+esc(title)+'</h2><p>Still open:</p>'+
  R.open.map(function(x){return '<p class="lbl">'+esc(x.replace(/^(\S+ )?t\d+ /,''))+'</p>';}).join('')+
  '<div class="foot"><button type="button" class="btn ghost" data-close="1" data-k="cancel">Cancel</button><button class="btn pri" id="reachgo">Mark reached</button></div></form></div>';}
function modalHtml(){var m=S.modal,g=grp(),no=!m.d;
 return '<div class="scrim" data-close="1" data-k="modal"><form class="modal" id="newf" role="dialog" aria-modal="true" aria-label="'+(m.goal?'Plan this goal':'New card')+'"><button type="button" class="x" data-close="1" data-k="x" aria-label="Close">'+ic('x',18)+'</button><h2>'+(m.goal?'Plan this goal':'New card')+'</h2>'+(m.goal?'<p class="lbl" style="margin:-8px 0 14px">The card is linked to the goal. A captain writes the plan in phases, and you approve it before work starts.</p>':'')+
 '<label class="f"><span>What is the task?</span><textarea id="nt" required placeholder="Describe it the way you would tell a captain">'+esc(m.t)+'</textarea></label>'+
 '<div class="two"><label class="f"><span>Project</span><select id="np" data-v="'+esc(m.p)+'">'+g.projects.map(function(p){return opt(p,p,m.p);}).join('')+'</select></label>'+
 '<label class="f"><span>Due <small>optional</small></span><select id="nd" data-v="'+m.d+'">'+[['','No date, goes to the backlog'],['today','Today'],['tomorrow','Tomorrow'],['week','This week'],['month','This month']].map(function(o){return opt(o[0],o[1],m.d);}).join('')+'</select></label></div>'+goalField(m)+
 '<label class="f"><span>How hard is it? <small>optional</small></span><select id="nh" data-v="'+m.h+'">'+opt('','Let the commander read it and decide',m.h)+opt('easy','Easy: a crew does it, no plan',m.h)+opt('hard','Hard: a captain plans it first',m.h)+'</select></label>'+
 '<label class="chk'+(no?' off':'')+'"><input type="checkbox" id="ns" data-v="'+(m.s&&!no?1:'')+'"'+(m.s&&!no?' checked':'')+(no?' disabled':'')+'><span><b>Start now</b><small>'+(no?'Pick a due date first. Without one the card waits in the backlog.':m.h?'The daemon starts a '+(m.h==='hard'?'captain':'crew')+' for it.':butlerUp(m.p)?'The commander of '+esc(m.p)+' judges it, then a session starts.':'The commander of '+esc(m.p)+' is not running. Say how hard it is, or start the commander first.')+'</small></span></label>'+
 '<div class="foot"><button type="button" class="btn ghost" data-close="1" data-k="cancel">Cancel</button><button class="btn pri">Create card</button></div></form></div>';}
/** Text of an agent: escaped, with the ids of cards and goals as links to them. */
function linked(text,p){return esc(text).replace(/\b[tg]\d+\b/g,function(id){var c=M.by[p+'/'+id],g=goalById(M,M.scope[p],id);if(g)return '<a href="#" data-openg="'+esc(goalKey(g))+'" title="'+esc(g.text)+'">'+id+'</a>';return c?'<a href="#" data-openc="'+esc(p+'/'+id)+'" title="'+esc(c.title)+'">'+id+'</a>':id;});}
function butlerHtml(){var g=grp(),p=S.bp;
 if(!S.butler)return '<button type="button" class="btn pri butler-b" data-act="butler" data-k="butler-b">'+ic('chat',16)+'Ask the commander</button>';
 var L=chatOf(M,p),open=L.length&&L[L.length-1].kind==='chat.asked';
 return '<section class="butler" data-k="butler" aria-label="Commander"><div class="bu-h">'+ic('chat',17)+'Commander of <select id="bp" data-v="'+esc(p)+'" aria-label="Project">'+g.projects.map(function(x){return opt(x,x,p);}).join('')+'</select><button type="button" class="x" data-act="butler" aria-label="Close">'+ic('x',17)+'</button></div><div class="bu-log" id="bulog" data-n="'+esc(p)+(L.length?L[L.length-1].seq:0)+'">'+
 (L.length?L.map(function(m){return m.kind==='chat.asked'?'<div class="say me">'+esc(m.text)+'</div>':'<div class="say it">'+linked(m.text,p)+'</div>';}).join(''):'<div class="say it">I keep the cards of '+esc(p)+'. Ask me where you are, or tell me what to start.</div>')+
 (!butlerUp(p)?'<div class="lbl">The commander of '+esc(p)+' is not running'+(open?'; it reads this when it starts':'')+'. Start it: squadrant launch '+esc(p)+'</div>':open?'<div class="lbl">The commander is reading.</div>':'')+
 '</div><div class="bu-q">'+['Where am I?','What waits for me?','What did I finish today?'].map(function(q){return '<button type="button" class="btn sm" data-ask="'+q+'">'+q+'</button>';}).join('')+'</div><form class="bu-in" id="buf"><input id="bui" data-k="bui:'+esc(p)+'" data-draft="chat:'+esc(p)+'" value="'+esc(S.drafts['chat:'+p]||'')+'" aria-label="Message to the commander" placeholder="Ask, or say what to start" autocomplete="off"><button class="btn pri" aria-label="Send">'+ic('send',15)+'</button></form></section>';}
` + AUTO_SCRIPT + REPORT_SCRIPT + GOAL_SCRIPT;
