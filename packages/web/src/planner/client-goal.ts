// t64: one goal in the drawer: its text, period and last day, its cards, and what happened to it. Plain text to the
// build, like client-auto.ts. What is typed is a draft (S.gd) until it is saved; cards are linked and taken off at once.
export const GOAL_SCRIPT = String.raw`
// ── one goal ──
function gnum(g){return '<span class="num">'+esc(g.id)+'</span> ';}
function endOf(h){return h==='day'?M.board.today:M.ends[h];}
/** What was changed in the form and is not saved: the fields that differ from the goal. With another period the day goes along, also when it is the goal's present one: without it the daemon would take the end of the period. */
function goalDraft(g){var d=S.gd[goalKey(g)]||{},o={};['text','horizon','deadline'].forEach(function(f){if(d[f]!==undefined&&((f==='text'?d[f].trim():d[f])!==g[f]||(f==='deadline'&&o.horizon)))o[f]=d[f];});return o;}
/** Forget what is as the goal has it, and a day that only came with a period: else it would come back as a change when the goal is changed elsewhere. */
function pruneDraft(g){var k=goalKey(g),d=S.gd[k];if(!d)return;
 if(d.text!==undefined&&d.text.trim()===g.text)delete d.text;if(d.horizon===g.horizon)delete d.horizon;
 if(!d.horizon&&(!d.picked||d.deadline===g.deadline)){delete d.deadline;delete d.picked;}
 if(!Object.keys(d).length)delete S.gd[k];}
function goalDirty(g){return Object.keys(goalDraft(g)).length>0;}
/** The period brings its own last day along, until a day was picked by hand. */
function typeGoal(g,f,v){var k=goalKey(g),d=S.gd[k]=S.gd[k]||{};d[f]=v;
 if(f==='deadline')d.picked=true;
 if(f==='horizon'&&!d.picked)d.deadline=endOf(v);
 render();}
function saveGoal(g){var k=goalKey(g),o=goalDraft(g),a={type:'goal.edit',id:g.id};
 if(!Object.keys(o).length)return;
 if(o.text!==undefined&&!o.text.trim()){toast('Say what the goal is.',1);focus('gd-text');return;}
 if(o.deadline===''){toast('Pick the last day.',1);focus('gd-day');return;}
 Object.keys(o).forEach(function(f){a[f]=f==='text'?o[f].trim():o[f];});
 doGoal(a).then(function(r){var d=S.gd[k];if(!r.ok||!d)return;
  // Typed on while it was saved: the rest stays.
  Object.keys(o).forEach(function(f){if(d[f]===o[f])delete d[f];});if(d.deadline===undefined)delete d.picked;if(!Object.keys(d).length)delete S.gd[k];render();});}

/** A goal's own card, short: what it is, how it stands, its phase, and the way out. */
function goalCard(g,c){var k=keyOf(c),L=lamp(c),open=g.state==='open';
 return '<div class="gc" data-openc="'+esc(k)+'" data-k="gc:'+esc(k)+'" tabindex="0"><b>'+num(c)+esc(c.title)+'</b><div class="bd"><span class="b p" style="--c:'+L[1]+'">'+(c.column==='backlog'&&!c.setup?'Backlog':L[0])+'</span>'+
  (grp().projects.length>1?'<span class="b p" style="--c:'+colour(c.project)+'">'+esc(c.project)+'</span>':'')+(c.due&&!ended(c)?'<span class="b'+(c.due<=M.board.today?' warn':'')+'" title="'+c.due+'">'+ic('clock',12)+dueText(c.due,M.board.today)+'</span>':'')+
  prB(c)+stackB(c)+liveB(c)+autoMarks(c)+'<span class="gc-r">'+(open&&!ended(c)?'<select id="gp-'+esc(k)+'" data-phasesel="'+esc(k)+'" data-v="'+(phaseOf(M,c)||'')+'" aria-label="Phase of '+esc(c.id)+'">'+phaseOpts(g,phaseOf(M,c))+'</select>':'')+
  (open&&c.stage!=='done'?btn('unlink',ic('x',13),{ghost:1,c:c,x:' title="Take it off this goal. The card stays on the board." aria-label="Take '+esc(c.id)+' off this goal"'}):'')+'</span></div>'+kidsHtml(c)+'</div>';}
function goalCards(g){var L=linkedTo(M,g).sort(function(a,b){return a.createdAt-b.createdAt;}),on=L.filter(function(c){return c.column!=='dropped';}),gone=L.filter(function(c){return c.column==='dropped';});
 function sec(name,list){return list.length?'<div class="gsec">'+name+'</div>'+list.map(function(c){return goalCard(g,c);}).join(''):'';}
 var ph=g.phases||[],rest=on.filter(function(c){return !phaseOf(M,c);});
 return ph.map(function(p){var list=on.filter(function(c){return phaseOf(M,c)===p.n;});return sec('Phase '+p.n+' · '+PHASE[p.state]+(list.length>1?' · side by side':''),list);}).join('')+
  sec(ph.length?'Not in the plan · '+rest.length:'Cards · '+rest.length,rest)+(on.length?'':'<p class="lbl">No cards yet.</p>')+sec('Dropped · '+gone.length,gone);}
/** Open cards of the group that are not in this goal, those without a goal first. */
function addable(g,q){return M.board.tasks.filter(function(c){return !c.parent&&M.scope[c.project]===g.scope&&c.goalId!==g.id&&c.stage!=='done'&&c.stage!=='dropped'&&(!q.trim()||matches(c,q));}).sort(function(a,b){return !!goalOf(M,a)-!!goalOf(M,b)||b.updatedAt-a.updatedAt;});}
function addHtml(g){if(S.gadd===null)return '<div class="ga"><button type="button" class="btn sm" data-gact="addc" data-g="'+esc(goalKey(g))+'">'+ic('plus',13)+'Add cards</button></div>';
 return '<div class="gadd" data-k="gadd"><div class="dh"><input id="gq" type="search" class="search" data-v="'+esc(S.gadd)+'" value="'+esc(S.gadd)+'" placeholder="Search by number or title" aria-label="Search cards to add" autocomplete="off"><button type="button" class="btn sm ghost" data-gact="noaddc">Close the list</button></div><div class="mgl">'+
  (addable(g,S.gadd).map(function(c){var was=goalOf(M,c);return '<button type="button" class="mgr" data-k="ga:'+esc(keyOf(c))+'" data-act="linkto" data-id="'+esc(keyOf(c))+'"><span>'+num(c)+esc(c.title)+'</span><em>'+(was?'<span class="b p" style="--c:'+hz(was)[2]+'" title="It moves here from '+esc(was.id+' '+was.text)+'">'+ic('target',12)+'moves from '+esc(was.id)+'</span>':'')+esc(names(c.column))+'</em></button>';}).join('')||'<p class="lbl">'+(S.gadd.trim()?'No open card matches.':'Every open card is in this goal.')+'</p>')+'</div></div>';}

/** The live check of the whole goal in words: its card, its report, what it says. */
function goalLive(g){var c=liveCardOf(g),f=c&&c.finished,no=f&&f.check&&f.check.noLiveCheck,L=c&&lamp(c);
 return '<div class="glive" data-k="glive"><b>Live check of the whole goal</b>'+(c?'<div class="bd"><a href="#" class="b k rel" style="--c:'+L[1]+'" data-openc="'+esc(keyOf(c))+'">'+esc(c.id)+' · '+(c.column==='backlog'&&!c.setup?'Backlog':L[0])+'</a>'+goalFoundB(g)+(c.live?liveB(c,'open the report'):'')+'</div>'+
  (f?'<p>'+esc(no?'No live check was made: '+no:f.note)+'</p>':''):'<p>None yet. Automatic mode makes one when the other cards of a goal in its run are done.</p>')+'</div>';}

/** What its work left open. A follow-up holds nothing up and never starts by itself: the operator leaves it, moves it in or drops it. */
function followHtml(g){var L=followUpsOf(M,g),n=openFollowUps(M,g),k=goalKey(g),live=g.state==='open'||g.state==='reached';if(!L.length)return '';
 return '<div class="glive gfu" data-k="gfu"><div class="dh"><b>Follow-ups · '+(n.length?n.length+' open':'none open')+'</b>'+(live&&n.length>1?'<button type="button" class="btn sm" data-gact="takeall" data-g="'+esc(k)+'">'+ic('plus',13)+'Move all '+n.length+' in</button>':'')+'</div>'+
  '<p>'+(g.state==='reached'?'The goal is reached and these stay open. Moving one in opens the goal again.':'Left open by the work of this goal. They do not hold it up, and none starts by itself. Moved in, they become its next phase'+(runsItself(g)?', which Automatic starts at once. The live check of the whole goal runs again after it':'')+'.'+
   (L.some(function(c){return M.board.projects.some(function(p){return p.name===c.project&&p.stacks;});})?' One whose card has a pull request that is not merged yet goes onto that: the card goes back to work with it.':''))+'</p>'+
  L.map(function(c){var ck=keyOf(c),of=M.by[c.project+'/'+c.followUp.of],free=!ended(c)&&!c.goalId,o=goalOf(M,c);
   return '<div class="gc" data-openc="'+esc(ck)+'" data-k="fu:'+esc(ck)+'" tabindex="0"><b>'+num(c)+esc(c.title)+'</b><div class="bd"><span class="b p" style="--c:'+lamp(c)[1]+'">'+(c.column==='backlog'&&!c.setup?'Backlog':lamp(c)[0])+'</span>'+
    '<span class="b" title="'+esc(of?of.title:'')+'">'+(of&&of.checksGoal?'found by the live check '+esc(of.id):'left open by the review of '+esc(c.followUp.of))+'</span>'+(o?'<span class="b p" style="--c:'+hz(o)[2]+'">'+ic('target',12)+'moved to '+esc(o.id)+'</span>':'')+
    (free?'<span class="gc-r">'+(live?btn('takein','Move in',{c:c}):'')+btn('drop','Drop',{ghost:1,c:c})+'</span>':'')+'</div></div>';}).join('')+'</div>';}

function goalForm(g){var d=goalDraft(g),v=function(f){return d[f]===undefined?g[f]:d[f];},dirty=goalDirty(g),k=goalKey(g);
 return '<form id="gdf" class="gdf" data-k="gdf:'+esc(k)+'" novalidate><label class="f"><span>Goal</span><textarea id="gd-text" data-gd="text" rows="2" data-v="'+esc(v('text'))+'">'+esc(v('text'))+'</textarea></label>'+
  '<div class="two"><label class="f"><span>Period</span><select id="gd-hz" data-gd="horizon" data-v="'+v('horizon')+'">'+HZ.map(function(h){return opt(h[0],h[1],v('horizon'));}).join('')+'</select></label>'+
  '<label class="f"><span>Last day</span><input type="date" id="gd-day" data-gd="deadline" min="'+M.board.today+'" data-v="'+v('deadline')+'" value="'+v('deadline')+'"></label></div>'+
  '<div class="acts" style="margin-top:0"><button class="btn sm pri" id="gd-save"'+(dirty?'':' disabled')+'>Save</button>'+(dirty?'<button type="button" class="btn sm ghost" data-gact="undraft" data-g="'+esc(k)+'">Put it back</button><span class="lbl">Not saved yet. The sessions at work on it are told when you save.</span>':'')+'</div></form>';}
function goalDrawer(g){var k=goalKey(g),open=g.state==='open',late=g.leftOver,n=linkedTo(M,g).filter(function(c){return c.column!=='dropped';}).length,tab=S.tab==='ghist'?'ghist':'cards';
 function b(act,label,pri){return '<button type="button" class="btn sm'+(pri?' pri':'')+'" data-gact="'+act+'" data-g="'+esc(k)+'">'+label+'</button>';}
 var acts=!open?b('reopen','Reopen',1):(late?b('carry','Carry over',!g.allDone)+b('letgo','Let go'):'')+(n?'':b('plan','Plan this goal'))+b('reach','Mark reached',g.allDone)+b('del','Delete');
 return side('Goal '+g.id,crumb()+'<h2>'+gnum(g)+esc(g.text)+'</h2>','<div class="bd"><span class="b p" style="--c:'+hz(g)[2]+'">'+ic('target',12)+hz(g)[1]+'</span>'+(open?'<span class="b'+(late?' warn':'')+'" title="'+g.deadline+'">'+ic('clock',12)+(late?'its period is over, ':'')+goalLeft(g)+'</span>':'<span class="b '+(g.state==='reached'?'good':'')+'">'+g.state.replace('-',' ')+'</span>')+
   (g.carried?'<span class="b warn">'+ic('roll',12)+'carried over '+plural(g.carried,'time')+'</span>':'')+goalMark(g)+'<span class="b">'+(n?g.done+' of '+plural(n,'card')+' done':'no cards yet')+'</span></div>'+phasesHtml(g)+whereHtml(g)+goalLive(g)+followHtml(g)+
  (open?goalForm(g):'<dl class="rows"><dt>Last day</dt><dd>'+g.deadline+'</dd></dl>')+'<div class="acts">'+acts+'</div>'+
  '<div class="tabs" role="tablist">'+[['cards','Cards '+n],['ghist','History '+g.history.length]].map(function(t){return '<button type="button" role="tab" aria-selected="'+(tab===t[0])+'" class="'+(tab===t[0]?'on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</button>';}).join('')+'</div>'+
  '<div data-k="tab:'+tab+'">'+(tab==='cards'?(open?addHtml(g):'')+goalCards(g):histBody({events:g.history}))+'</div>','goal:'+k);}
`;
