// t35: the Settings and Report views of the Planner page, the mode button and the marks of automatic mode. Plain text
// to the build, from the state S and the model M like client-cards.ts. The approved prototype is the pattern.
export const AUTO_SCRIPT = String.raw`
var MODES={manual:['Manual','hand','var(--f-unsorted)','You decide everything.'],patrol:['Patrol','roll','var(--f-short)','Hanging cards are found and repaired. You still accept plans and say done.'],
  automatic:['Automatic','play','var(--f-records)','Patrol, plus plans are accepted, phases started and done said for the goals in the run.']};
/** The project whose settings are shown: a group has a mode and a done.yaml per project. */
function setProj(){var L=grp().projects;return L.indexOf(S.setp)>=0?S.setp:L.filter(function(p){return !V.off[p];})[0]||L[0];}
function projOf(p){return M.board.projects.filter(function(x){return x.name===p;})[0]||{};}
function modeOf(p){var m=projOf(p).mode;return m?m.is:'manual';}
function runOf(scope){return (M.board.runs||[]).filter(function(r){return r.scope===scope;})[0];}
function inRun(scope){return M.board.goals.filter(function(g){return g.scope===scope&&g.state==='open'&&g.run;}).sort(function(a,b){return a.run.place-b.run.place;});}
function runCards(g){return M.board.tasks.filter(function(c){return c.goalId===g.id&&M.scope[c.project]===g.scope&&!c.parent&&c.stage!=='dropped';});}
/** Does automatic mode decide in this group at all? */
function anyAuto(){return grp().projects.some(function(p){return modeOf(p)==='automatic';});}
function setOf(p){return S.sets[p]||{};}
function plural(n,w){return n+' '+w+(n===1?'':'s');}
function timeLeft(at){var s=Math.max(0,Math.round((at-Date.now())/1000)),m=Math.floor(s/60),r=s%60;return m+':'+(r<10?'0':'')+r;}
function hhmm(at){var d=new Date(at);return (d.getHours()<10?'0':'')+d.getHours()+':'+(d.getMinutes()<10?'0':'')+d.getMinutes();}
function whenAt(at){var n=days(dayOf(at),dayOf(S.now));return (n===0?'today ':n===1?'yesterday ':dayOf(at)+' ')+hhmm(at);}

// ── beside the title ──
function viewNav(){var all=grp().projects,p=setProj(),m=MODES[modeOf(p)],more=all.length>1;
 return '<div class="seg views" data-k="views" role="group" aria-label="View">'+[['board','Board'],['settings','Settings'],['report','Report']].map(function(v){return '<button type="button" class="'+(S.view===v[0]?'on':'')+'" aria-pressed="'+(S.view===v[0])+'" data-view="'+v[0]+'">'+v[1]+'</button>';}).join('')+'</div>'+
  '<button type="button" class="btn modeb" data-k="modeb" data-view="settings" title="Mode of '+esc(p)+'. Click to change it."><span style="color:'+m[2]+'">'+ic(m[1],15)+'</span>'+(more?esc(p)+': ':'')+m[0]+'</button>';}

// ── the marks on the board ──
function autoMarks(c){var o='';
 if(c.decided&&c.decided.length)o+='<span class="b k auto" title="'+esc(c.decided.map(function(d){return d.choice+' → '+d.picked;}).join('\n'))+'">'+plural(c.decided.length,'choice')+' made for you</span>';
 if(c.unsure&&!ended(c))o+=c.finished&&!going(c)&&!c.more?'<span class="b k built" title="'+esc(c.unsure.why)+'">built locally, not sure</span>':'<span class="b warn" title="'+esc(c.unsure.why)+'">not sure</span>';
 if(c.parked&&!ended(c))o+='<span class="b warn" title="'+esc(c.parked.reason)+'">parked</span>';
 return o;}
/** Not the question once more, when that is why it is parked. */
function parkedHtml(c){if(!c.parked||ended(c))return '';var same=c.question&&c.question.text===c.parked.reason;
 return '<div class="q'+(same?' soft':'')+'"><div class="who">'+ic('hand',13)+'Parked</div>'+(same?'':'<p>'+esc(c.parked.reason)+'</p>')+'<p class="told">Automatic mode leaves it alone until you do something with it.</p></div>';}
function decidedHtml(c){var L=c.decided||[];if(!L.length)return '';
 return '<div class="gsec">Decided for you</div>'+L.map(function(d){return '<div class="ri"><dl><dt>The choice</dt><dd>'+esc(d.choice)+'</dd><dt>Picked</dt><dd>'+esc(d.picked)+'</dd><dt>Why</dt><dd>'+esc(d.why)+'</dd>'+(d.undo?'<dt>Undo</dt><dd>'+esc(d.undo)+'</dd>':'')+'</dl></div>';}).join('');}
/** "automatic · 2 of 3" on a goal of the run. */
function goalMark(g){if(!g.run||g.state!=='open'||!anyAuto())return '';var L=inRun(g.scope),i=L.map(goalKey).indexOf(goalKey(g));
 return '<span class="b k auto" title="In the run of Automatic">'+ic('play',11)+'automatic · '+(i+1)+' of '+L.length+'</span>';}
/** A goal that runs by itself has no phase for the operator to start. */
function runsItself(g){return !!g.run&&!!g.run.goAt&&anyAuto();}

// ── settings ──
function phaseMarks(g){return g.phases?'<div class="phs">'+g.phases.map(function(p){var d=p.cards.filter(function(c){return c.through;}).length;
 return '<span class="ph '+p.state+'" title="Phase '+p.n+': '+esc(p.cards.map(function(c){return c.id+' '+c.title;}).join(', '))+'"><b>'+p.n+'</b>'+(p.state==='through'?ic('check',11):'')+(d&&p.state!=='through'?d+'/':'')+p.cards.length+'</span>';}).join('')+'</div>':'';}
/** Where a goal of the run is, in one sentence. */
function runState(g){var r=runOf(g.scope),cards=runCards(g),parked=cards.filter(function(c){return c.parked&&!ended(c);}),n=(g.phases||[]).length,at=(g.phases||[]).filter(function(p){return p.cards.some(function(c){var k=M.by[c.project+'/'+c.id];return k&&k.stage!=='done';});})[0];
 var local=cards.filter(function(c){return c.unsure&&c.finished&&!ended(c)&&!going(c)&&!c.more;}),safer=g.run.saferSince?'the safer plan, one card at a time':'';
 if(cards.length&&cards.every(function(c){return c.stage==='done';}))return {cls:'good',icon:'check',text:'through: '+plural(n,'phase')};
 if(!g.run.goAt)return !n?{cls:'warn',icon:'hand',text:'has no plan yet',more:'Tell the commander to plan it. The goals behind it go on.'}:{cls:'warn',icon:'clock',text:'waits for your go'+(g.run.waitsUntil?': <span data-left="'+g.run.waitsUntil+'">'+timeLeft(g.run.waitsUntil)+'</span> left, then the safer plan starts':''),go:1};
 if(r&&!r.endedAt&&r.active===g.id)return {cls:'k run',icon:'play',text:'running'+(safer?' '+safer:'')+': phase '+(at?at.n:n)+' of '+(n?g.phases[n-1].n:0),cards:parked};
 if(parked.length||local.length)return {cls:'warn',icon:'hand',text:'waits for you: '+parked.map(function(c){return c.id+' parked';}).concat(local.map(function(c){return c.id+' built locally, not sure';})).join(', '),more:'The run does not stop for it.',cards:parked.concat(local)};
 return {cls:'',icon:'',text:'next'+(safer?', with '+safer:'')};}
function secHtml(k,icon,title,right,body,off){return '<section class="sec'+(off?' off':'')+'" data-k="sec:'+k+'"><h2>'+ic(icon,17)+title+'<span class="r">'+right+'</span></h2>'+body+'</section>';}
function numRow(id,label,v,min,max,unit,hint){return '<label for="'+id+'">'+label+'</label><span><input class="in" id="'+id+'" type="number" min="'+min+'" max="'+max+'" data-v="'+v+'" value="'+v+'" data-num="'+id+'">'+(unit?' '+unit:'')+'</span><span class="h">'+hint+'</span>';}
function xb(act,label,o){o=o||{};return '<button type="button" class="btn sm'+(o.pri?' pri':'')+(o.ghost?' ghost':'')+'" data-xact="'+act+'"'+(o.g?' data-g="'+esc(goalKey(o.g))+'"':'')+(o.x||'')+(o.off?' disabled':'')+'>'+label+'</button>';}
function settingsHtml(){var p=setProj(),mode=modeOf(p),auto=mode==='automatic',pat=mode!=='manual',D=setOf(p),C=D.settings||{},F=D.file||{},all=grp().projects,o='<div class="set">';
 // the mode
 o+=secHtml('mode','sys','Mode',all.length>1?'<span class="seg" role="group" aria-label="Project">'+all.map(function(x){return '<button type="button" class="'+(x===p?'on':'')+'" aria-pressed="'+(x===p)+'" data-setp="'+esc(x)+'">'+esc(x)+'</button>';}).join('')+'</span>':'',
  '<p class="hint">For the project '+esc(p)+'. It stays as you set it until you change it.</p><div class="modes" role="radiogroup" aria-label="Mode">'+['manual','patrol','automatic'].map(function(k){var m=MODES[k];return '<button type="button" role="radio" aria-checked="'+(mode===k)+'" class="mode'+(mode===k?' on':'')+'" style="--c:'+m[2]+'" data-mode="'+k+'"><b><i></i>'+m[0]+'</b><span>'+m[3]+'</span></button>';}).join('')+'</div>'+
  (S.refused===p?'<div class="q bad" data-k="refused"><div class="who">'+ic('hand',13)+'Automatic is not switched on</div><p>The done.yaml of '+esc(p)+' has no review step before review. In Automatic nobody looks at the work before it is marked done, so a fresh agent has to.</p><div class="acts" style="margin-top:0">'+xb('addreview',ic('plus',13)+'Add the standard review step',{pri:1})+xb('norefuse','Stay in '+MODES[mode][0],{ghost:1})+'</div></div>':'')+
  (auto?'<p class="hint" style="margin:10px 0 0">Every decision the mode makes is in the history as "automatic mode", never as your word. Marking a goal reached, dropping a card and anything outside done.yaml stay yours.</p>':''));
 // the run
 var run=inRun(V.group),r=runOf(V.group),onAuto=anyAuto(),b='';
 b+=run.map(function(g,i){var s=runState(g);
  return '<div class="rrow" data-k="run:'+esc(goalKey(g))+'"><span class="pos">'+(i+1)+'</span><div><div class="t"><small>'+esc(g.id)+'</small>'+esc(g.text)+'</div>'+phaseMarks(g)+
   '<div class="rsay"><span class="b '+s.cls+'"'+(s.cls==='k run'?' style="--c:var(--f-plans)"':'')+'>'+(s.icon?ic(s.icon,12):'')+s.text+'</span>'+(s.more?'<span>'+s.more+'</span>':'')+'</div>'+
   (s.go?'<div class="ga">'+xb('go',ic('play',12)+'Go',{pri:1,g:g})+xb('plan','Look at the plan',{g:g})+'</div>':'')+
   (s.cards&&s.cards.length?'<div class="ga">'+s.cards.slice(0,4).map(function(c){return '<button type="button" class="btn sm" data-showc="'+esc(keyOf(c))+'">Show '+esc(c.id)+'</button>';}).join('')+'</div>':'')+
   '</div><div class="rb">'+xb('up',ic('up',14),{ghost:1,g:g,off:!i,x:' title="Earlier" aria-label="Move '+esc(g.id)+' earlier"'})+xb('down',ic('down',14),{ghost:1,g:g,off:i===run.length-1,x:' title="Later" aria-label="Move '+esc(g.id)+' later"'})+xb('out',ic('x',14)+'Remove',{ghost:1,g:g,x:' title="Take it out of the run. Its sessions go on; nothing more is decided for it."'})+'</div></div>';}).join('');
 if(!run.length)b+='<p class="hint" style="margin:8px 0">No goal is in the run. Automatic decides nothing until you add one, or tell the commander what you want finished.</p>';
 var rest=M.board.goals.filter(function(g){return g.scope===V.group&&g.state==='open'&&!g.run;});
 b+='<div class="ga" style="margin-top:10px">'+(S.addrun?'<select id="addrun" aria-label="Goal to add">'+rest.map(function(g){return '<option value="'+esc(g.id)+'">'+esc(g.id)+' · '+esc(g.text)+'</option>';}).join('')+'</select>'+xb('addok','Add to the run',{pri:1,off:!rest.length})+xb('addno','Cancel',{ghost:1}):xb('add',ic('plus',13)+'Add a goal',{off:!rest.length})+'<span class="lbl">Or tell the commander what you want finished: it makes the goal, plans it and asks for your go.</span>')+'</div>';
 if(r&&!r.endedAt&&r.pausedUntil>S.now)b='<div class="q bad" data-k="paused"><div class="who">'+ic('clock',13)+'Nothing new is started until '+hhmm(r.pausedUntil)+'</div><p>'+esc(r.pausedWhy||'')+'</p></div>'+b;
 o+=secHtml('run','target','The run',onAuto?'<span class="lbl">Goals run one after another, in this order.</span>':'<span class="b soft">runs only in Automatic</span>',b);
 // the limits
 if(D.settings)o+=secHtml('limits','hard','Limits','<span class="lbl">For every project on this machine.</span>','<div class="kv">'+
  numRow('sessions','Sessions at work at once',C.sessions,1,12,'','What a phase starts beyond this waits in line. A card you start by hand is never held back.')+
  numRow('waitMinutes','Wait for your go on a goal plan',C.waitMinutes,1,240,'min','After that the safer plan starts: the cards it is sure of one at a time, the others built last and kept local.')+
  (D.mac?'<span>Keep the Mac awake during a run</span><button type="button" class="sw'+(C.keepAwake?' on':'')+'" role="switch" aria-checked="'+!!C.keepAwake+'" aria-label="Keep the Mac awake during a run" data-xact="awake"></button><span class="h">'+(C.keepAwake?(D.power?'<span class="b '+(D.power.onBattery?'warn':'good')+'">on the charger: '+(D.power.onBattery?'no, '+D.power.percent+' %':'yes')+'</span> ':'')+'The lid has to stay open. A run that was cut by sleep goes on when the Mac wakes.':'Off. If the Mac sleeps, the run goes on when it wakes.')+'</span>'
   :'<span>Keep the machine awake</span><span></span><span class="h">Only on a Mac. Here the machine may sleep, and the run goes on when it wakes.</span>')+'</div>');
 // the patrol
 o+=secHtml('patrol','live','Patrol',pat?'<span class="b good">on</span>':'<span class="b soft">off</span>','<p class="hint">A script in a process of its own looks at the open cards. It repairs what it can. The commander is woken only for what is left, and a quiet patrol costs no tokens.</p>'+
  (D.settings?'<div class="kv">'+numRow('patrolMinutes','Every',C.patrolMinutes,5,240,'min','')+'</div>':'')+'<div class="ga">'+xb('patrol',ic('play',12)+'Run now',{off:!pat})+'</div>'+patrolHtml(p),!pat);
 // done.yaml
 o+=secHtml('done','check','What Done does','<span class="mono lbl">'+esc(F.path||'')+'</span>',yamlHtml(p,F));
 // the last report
 o+='<section class="sec last" data-k="sec:last">'+ic('report',15)+' Last report: '+(r&&r.report?'<button type="button" class="lnk" data-view="report">the run of '+whenAt(r.startedAt)+'</button>':'<span class="lbl">there was no run yet.</span>')+'</section>';
 return o+'</div>';}
function patrolHtml(p){var P=(M.board.patrol||{})[p];if(!P||(!P.at&&!P.running))return P&&P.next?'<p class="hint" style="margin:10px 0 0">The first one is at '+hhmm(P.next)+'.</p>':'';
 var L=P.last||{},fixed=M.events.filter(function(e){return e.kind==='patrol.repaired'&&e.project===p&&P.at&&e.at>=P.at-3e5&&e.at<=P.at+3e5;}),rest=L.left||[];
 function li(id,text){return '<li><code>'+esc(id)+'</code><span>'+esc(text)+'</span></li>';}
 return '<div class="pt"><h3>'+(P.running?'A patrol is out now':'Last patrol: '+whenAt(P.at)+' · '+(L.failed?'it failed: '+esc(L.failed):plural(L.found||0,'finding')))+(P.next?' · next at '+hhmm(P.next):'')+'</h3>'+
  (fixed.length||rest.length?'<div class="two2"><div><h3>Repaired by script</h3><ul>'+(fixed.map(function(e){return li(e.task||'',e.text.replace(/^Patrol: /,''));}).join('')||'<li>Nothing.</li>')+'</ul></div><div><h3>Handed to the commander</h3><ul>'+(rest.map(function(x){return li(x.task,x.says);}).join('')||'<li>Nothing.</li>')+'</ul></div></div>':'')+'</div>';}
/** What was typed for a project's file, until it is saved. was: the text of the file when the typing began, whatever is on disk by now. */
function yamlOf(p){return S.yaml[p]||(S.yaml[p]={text:null,was:null,msg:null,ok:false,v:0});}
function yamlHtml(p,F){var Y=yamlOf(p),lists=[['pre','Before review','runs when the work passed the local gate'],['done','Done','runs when done is said: by you, or by Automatic']];
 if(!setOf(p).file)return '<p class="hint">'+(S.setErr?esc(S.setErr):'Reading the file.')+'</p>';
 var review=(F.pre||[]).some(function(s){return s.review;}),dirty=Y.text!==null&&Y.text!==F.text;
 return '<p class="hint">Done in '+esc(p)+' is what this file says. Automatic says done; these steps decide what that is.</p>'+
  (F.error?'<div class="q bad"><div class="who">'+ic('hand',13)+'The file cannot be used</div><p>'+esc(F.error)+'</p></div>':'<div class="two2">'+lists.map(function(x){var st=F[x[0]]||[];
   return '<div><div class="runh" style="margin:0">'+x[1]+' · '+x[2]+'</div><ul class="steps">'+(st.length?st.map(function(s){return '<li class="ok"><i></i><span><b>'+esc(s.name)+'</b><em class="who">'+(s.session?'session':'daemon')+'</em>'+(s.review?' <span class="b k auto">review</span>':'')+'</span></li>';}).join(''):'<li><span>Nothing.</span></li>')+'</ul></div>';}).join('')+'</div>')+
  (review||F.error?'':'<div class="q soft"><div class="who">'+ic('hand',13)+'No review step</div><p>Automatic cannot be switched on without one.</p><div class="acts" style="margin-top:0">'+xb('addreview',ic('plus',13)+'Add the standard review step')+'</div></div>')+
  '<div class="runh" style="margin-top:16px">Edit the file</div><textarea class="yaml" id="yaml" data-k="yaml:'+esc(p)+':'+Y.v+'" data-yaml="'+esc(p)+'" spellcheck="false" aria-label="done.yaml of '+esc(p)+'">'+esc(Y.text===null?F.text||'':Y.text)+'</textarea>'+
  '<p class="ymsg'+(Y.msg?(Y.ok?' ok':' bad'):'')+'" data-k="ymsg">'+(Y.msg?esc(Y.msg):dirty?'Changed. Check it before you save.':'A change is checked before it is saved. A file that cannot be used is never written.')+'</p>'+
  '<div class="acts">'+xb('ycheck','Check',{off:!dirty})+xb('ysave','Save',{pri:1,off:!dirty||!Y.ok})+xb('yback','Back to the saved file',{ghost:1,off:Y.text===null})+'</div>';}

// ── the plan of a goal that waits for the go ──
function planHtml(){var g=goalAt(S.planOf);if(!g)return '';var safer=g.run&&g.run.safer;
 function row(c){return '<div class="ri"><div class="hd"><span class="num">'+esc(c.id)+'</span><b>'+esc(c.title)+'</b>'+(c.difficulty?'<span class="b">'+ic(c.difficulty==='hard'?'cap':'crew',12)+(c.difficulty==='hard'?'captain':'crew')+'</span>':'')+(c.unsure?'<span class="b warn">not sure</span>':'')+'</div>'+(c.doneWhen?'<p><b>Done when:</b> '+esc(c.doneWhen)+'</p>':'')+(c.unsure?'<div class="q" style="margin-top:6px"><div class="who">'+ic('q',13)+'Not sure</div><p>'+esc(c.unsure.why)+' It would be built like this: '+esc(c.unsure.reading)+'</p></div>':'')+'</div>';}
 return side('The plan of '+g.id,'<h2>The plan of '+esc(g.id)+'</h2><p class="desc">'+esc(g.text)+'</p><p class="lbl">Say Go, tell the commander what to change, or let the wait run out: then the safer plan starts.</p>',
  (g.phases||[]).map(function(p,i){return '<div class="gsec">Phase '+p.n+(p.cards.length>1?' · side by side':'')+(i?' · after phase '+g.phases[i-1].n:'')+'</div>'+p.cards.map(function(c){var k=M.by[c.project+'/'+c.id];return k?row(k):'';}).join('');}).join('')+
  (safer?'<div class="gsec">If you do not answer: the safer plan</div><div class="ri"><p>'+esc(String(safer.order||'').replace(/ *> */g,', then '))+', one at a time, each through to done. A card marked "not sure" is built last with the reading above; it stays local, not pushed, and waits for you.</p></div>':'')+
  '<div class="acts" style="margin-top:18px">'+xb('go',ic('play',14)+'Go',{pri:1,g:g})+'<button type="button" class="btn sm ghost" data-close="1">Close</button></div>','plan:'+goalKey(g));}

// ── what these buttons do ──
/** The settings are read when they are looked at: they are no part of the board. */
function readSets(){if(S.view!=='settings'||!M||!M.groups.length)return Promise.resolve();var p=setProj();
 return get('settings/'+encodeURIComponent(p)).then(function(r){var old=S.sets[p];S.setErr='';S.sets[p]=r;var Y=yamlOf(p);
  // The file changed on disk while nothing was typed here: show it.
  if(old&&old.file&&r.file&&old.file.text!==r.file.text&&Y.text===null)Y.v++;render();},function(e){S.setErr=e.message;render();});}
function setAct(p,action){return act(p,action).then(function(r){return readSets().then(function(){return r;});});}
function runAct(action){return doGoal(action);}
var XACTS={
  norefuse:function(){S.refused=null;render();},
  addreview:function(){var p=setProj(),want=S.refused===p;setAct(p,{type:'workflow.add-review'}).then(function(r){if(!r.ok)return;S.refused=null;S.yaml[p]={text:null,msg:null,ok:false,v:yamlOf(p).v+1};if(want)setAct(p,{type:'mode.set',mode:'automatic'});else render();});},
  add:function(){S.addrun=true;render();focus('addrun');},addno:function(){S.addrun=false;render();},
  addok:function(){var s=document.getElementById('addrun');if(s&&s.value)runAct({type:'goal.include',id:s.value}).then(function(r){if(r.ok){S.addrun=false;render();}});},
  go:function(g){if(S.planOf)closeOne();runAct({type:'goal.go',id:g.id});},
  plan:function(g){openLayer();S.planOf=goalKey(g);render();},
  up:function(g){var L=inRun(g.scope),i=L.indexOf(g);if(i>0)runAct({type:'goal.include',id:g.id,before:L[i-1].id});},
  down:function(g){var L=inRun(g.scope),i=L.indexOf(g),a={type:'goal.include',id:g.id};if(L[i+2])a.before=L[i+2].id;runAct(a);},
  out:function(g){runAct({type:'goal.exclude',id:g.id});},
  awake:function(){var p=setProj(),C=setOf(p).settings;setAct(p,{type:'settings.set',keepAwake:!C.keepAwake});},
  patrol:function(){act(setProj(),{type:'patrol.run'});},
  ycheck:function(){checkYaml(setProj());},
  ysave:function(){var p=setProj(),Y=yamlOf(p),text=Y.text;setAct(p,{type:'workflow.save',text:text,was:Y.was}).then(function(r){if(r.ok&&Y.text===text)S.yaml[p]={text:null,msg:null,ok:false,v:Y.v+1};else if(!r.ok){Y.msg=r.message||Y.msg;Y.ok=false;}render();});},
  yback:function(){var p=setProj();S.yaml[p]={text:null,msg:null,ok:false,v:yamlOf(p).v+1};render();}
};
function checkYaml(p){var Y=yamlOf(p),text=Y.text;return post('check-workflow',{project:p,text:text}).then(function(r){if(Y.text!==text)return;Y.ok=r.ok;Y.msg=r.message;render();});}
function setMode(k){var p=setProj();if(k===modeOf(p))return;
 setAct(p,{type:'mode.set',mode:k}).then(function(r){S.refused=!r.ok&&k==='automatic'&&/no review step/.test(r.message||'')?p:null;render();});}
/** A number counts when the field is left or Enter is pressed; one that is out of range goes back. */
function setNum(t){var v=Number(t.value),p=setProj(),a={type:'settings.set'};if(String(v)===t.getAttribute('data-v'))return;
 if(!t.value||v%1||v<+t.min||v>+t.max){toast('A whole number from '+t.min+' to '+t.max+'.',1);t.value=t.getAttribute('data-v');return;}
 a[t.getAttribute('data-num')]=v;setAct(p,a).then(function(r){if(!r.ok)t.value=t.getAttribute('data-v');});}
function setView(v){if(S.view===v)return;S.view=v;S.menu=null;render();if(v==='settings')readSets();else if(v==='report')readReport();}
setInterval(function(){[].forEach.call(document.querySelectorAll('[data-left]'),function(e){e.textContent=timeLeft(+e.getAttribute('data-left'));});},1000);
setInterval(function(){if(!document.hidden){if(S.view==='settings')readSets();else if(S.view==='report')readReport();}},10000);

// ── the report ──
var WHERE={yes:function(w){return whereB('good','check',w.has+' of '+w.of);},part:function(w){return whereB('warn','clock',w.has+' of '+w.of);},no:function(w){return whereB('warn','clock','0 of '+w.of);},unknown:function(){return whereB('','hand','not known');}};
function whereB(c,i,t){return '<span class="b '+c+'">'+ic(i,12)+t+'</span>';}
function readReport(){if(S.view!=='report'||!M||!M.groups.length)return Promise.resolve();var s=V.group;
 return get('report/'+encodeURIComponent(s)).then(function(r){S.reports[s]=r;render();},function(e){S.reports[s]={error:e.message};render();});}
function reportHtml(){var R=S.reports[V.group];
 if(!R)return '<p class="lbl">Reading the report.</p>';if(R.error)return '<p class="lbl">'+esc(R.error)+'</p>';
 if(!R.run)return '<div class="later"><h2>There was no run yet</h2><p>After a run of Automatic this page says what was done, what was decided for you and what waits for you.</p></div>';
 var none='<div class="ri"><p>Nothing.</p></div>';
 function part(name,c,rows){return '<div class="rsec" style="--c:'+c+'"><i></i>'+name+'</div>'+(rows.join('')||none);}
 function row(x,more){var c=M.by[x.project+'/'+x.id],u=x.pr&&safeUrl(x.pr.url);return '<div class="ri"><div class="hd"><span class="num">'+esc(x.id)+'</span><b'+(c?' class="opens" data-openc="'+esc(x.project+'/'+x.id)+'" tabindex="0"':'')+'>'+esc(x.title)+'</b>'+(x.pr?(u?'<a target="_blank" rel="noreferrer" href="'+esc(u)+'"':'<span')+' class="b k pr '+esc(x.pr.state)+'">'+ic('pr',12)+(x.pr.number?'#'+x.pr.number:'PR')+' '+esc(x.pr.state)+(u?'</a>':'</span>'):'')+'</div>'+more+'</div>';}
 function p(t){return t?'<p>'+esc(t)+'</p>':'';}
 var G=R.goals,sum=function(k){return G.reduce(function(n,g){return n+g[k].length;},0);},r=R.run;
 return '<div class="rep"><section class="sec" data-k="rep:head"><h2>'+ic('report',17)+'The run of '+whenAt(r.startedAt)+'<span class="r"><span class="lbl">'+(r.endedAt?'to '+whenAt(r.endedAt):'it goes on')+'</span></span></h2><p class="hint" style="margin-bottom:0">'+plural(G.length,'goal')+'.'+(r.report?' File: <span class="mono">'+esc(r.report)+'</span>':'')+'</p>'+(R.pauses||[]).map(p).join('')+'</section>'+
  '<div class="tiles" data-k="rep:tiles">'+[['done','var(--good)','card done','cards done'],['decided','var(--f-records)','choice made for you','choices made for you'],['waits','var(--warn)','card waits for you','cards wait for you'],['unchecked','var(--f-unsorted)','card not fully checked','cards not fully checked']].map(function(t){var n=sum(t[0]);return '<div class="tile" style="--c:'+t[1]+'"><b>'+n+'</b><span>'+(n===1?t[2]:t[3])+'</span></div>';}).join('')+'</div>'+
  G.map(function(g){return '<section class="sec" data-k="rep:'+esc(g.id)+'"><h2><span class="num">'+esc(g.id)+'</span>'+esc(g.text)+'</h2>'+(g.note?'<p class="hint">'+esc(g.note)+'</p>':'')+
   part('Done','var(--good)',g.done.map(function(x){return row(x,p(x.did));}))+
   part('Decided for you','var(--f-records)',g.decided.map(function(x){return row(x,x.plan?p('Its plan was accepted'+(x.review?' after a review by '+x.review:'')+': '+x.plan):'<dl><dt>The choice</dt><dd>'+esc(x.choice)+'</dd><dt>Picked</dt><dd>'+esc(x.picked)+'</dd><dt>Why</dt><dd>'+esc(x.why)+'</dd>'+(x.undo?'<dt>Undo</dt><dd>'+esc(x.undo)+'</dd>':'')+'</dl>');}))+
   ((g.redone||[]).length?part('Failed and sent back','var(--warn)',g.redone.map(function(x){return row(x,p(x.sentBack?'Sent back '+plural(x.sentBack,'time')+'.':'Not sent back.')+x.what.map(p).join(''));})):'')+
   ((g.filed||[]).length?part('Cards the sessions filed','var(--f-plans)',g.filed.map(function(x){return row(x,p(x.says));})):'')+
   part('Waiting for you','var(--warn)',g.waits.map(function(x){return row(x,p(x.says)+(x.where?'<p>Answer in '+esc(x.where)+'</p>':''));}))+
   (g.rest.length?part(r.endedAt?'Not started, or still at work':'At work, or still to come','var(--f-plans)',g.rest.map(function(x){return row(x,p(x.says));})):'')+
   part('Not checked','var(--f-unsorted)',g.unchecked.map(function(x){return row(x,p(x.says));}))+
   part('Patrol','var(--f-short)',(g.patrol||[]).map(function(x){return row(x,p(x.says));}))+
   (g.live?part('Live check of the whole goal','var(--good)',[(g.live.id?row:function(_,h){return '<div class="ri">'+h+'</div>';})(g.live,p(g.live.says)+(g.live.evidence?'<p>Evidence: <span class="mono">'+esc(g.live.evidence)+'</span></p>':''))]):'')+
   (g.where?part('Where the work is, looked up '+whenAt(g.where.at),'var(--f-records)',g.where.rows.map(function(w){return '<div class="ri"><div class="hd"><b>'+esc(w.what)+'</b>'+WHERE[w.state](w)+'</div>'+p(w.says)+'</div>';})):'')+
   part('Goal check, read by an agent','var(--f-plans)',g.check?['<div class="ri">'+(g.check.verdict?'<div class="hd"><b>'+esc(g.check.verdict)+'</b></div>':'')+p(g.check.text)+'</div>']:['<div class="ri"><p>It was not made.</p></div>'])+
   (g.state==='open'?'<p class="yours">The goal is not marked reached: that is yours.</p>':'')+'</section>';}).join('')+'</div>';}
`;
