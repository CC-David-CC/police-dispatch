// Run with Node. This fixture has its own DOM, session and transport.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountWorkspace} from '../workspace.mjs';
import {mount} from '../index.mjs';

const owner = 'synthetic-staff', exercise = 'example', actor = 'Tester';
const seat = {exercise, actor, name:'Workshop', profile:'Fixture', mode:'training', role:'officer', onDuty:true};
const queued = JSON.stringify([{command:{action:'Unit status',call:1,unit:'Fixture',
  expectedState:'Assigned',state:'Acknowledged',mutation:'00000000-0000-0000-0000-000000000001'}}]);
const key = 'police.training.' + owner;
const outboxKey = key + '.outbox.' + exercise + '.' + actor;

class Element {
  innerHTML = '';
  textContent = '';
  dataset = {};
  children = [];
  events = {};
  attrs = {};
  append(...nodes) { this.children.push(...nodes); }
  remove() {}
  focus() {}
  contains() { return false; }
  addEventListener(name, listener) { this.events[name] = listener; }
  setAttribute(key, value) { this.attrs[key] = value; }
  querySelector(selector) {
    const node = new Element();
    if (selector.startsWith('[data-add=')) node.previousElementSibling = new Element();
    return node;
  }
  querySelectorAll() { return []; }
}

function fixture(t, answer, {guest=false, office=false, admin, local=false, initial={}, confirm, render}={}) {
  const calls = [], actions = [], storage = new Map(Object.entries(initial));
  const auth = {public:{sub:owner, kind:guest?'anonymous':'registered'}};
  const ctx = {valid:()=>auth.public.sub===owner, files:{
    async request(op,data) {
      calls.push([op,data]);
      if (op==='admin-status') return admin;
      return answer(op,data);
    }
  }};
  const host = {session:()=>auth,ui:{confirm},storage:{accountFileContext:async()=>ctx},desktop:{
    closePopups(){actions.push('close');},
    showStatus(type,anchor){actions.push([type,anchor.dataset.op]);},
    launch(id){actions.push(id);}
  }};
  let poll;
  globalThis.document={createElement:()=>new Element(),activeElement:null};
  globalThis.location={hostname:local?'127.0.0.1':'example.invalid'};
  globalThis.sessionStorage={
    getItem:k=>storage.get(k)??null,
    setItem:(k,v)=>storage.set(k,v),
    removeItem:k=>storage.delete(k)
  };
  globalThis.window=new EventTarget();
  globalThis.setInterval=fn=>(poll=fn);
  globalThis.clearInterval=()=>{};
  globalThis.fetch=()=>{actions.push('unexpected-fetch');throw Error('External access forbidden');};
  Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true});
  const view=admin ? mount(host) : mountWorkspace(host,render || (()=>'<p>Current desk</p>'),office?'officer':'dispatcher');
  t.after(()=>view.dispose());
  const root=view.element, [bar,status,content]=root.children;
  async function click(op, button=new Element()) {
    button.dataset={op,exercise};
    button.closest=()=>button;
    await root.events.click({target:button});
  }
  return {root,bar,content,status,auth,ready:view.ready,click,actions,calls,poll,storage};
}

for (const office of [false,true]) {
  const app=office?'Records':'Dispatch';
  test(app+' guest uses native Session and Portal without a desk request',async t=>{
    const s=fixture(t,null,{guest:true,office});
    await s.ready;
    assert.match(s.content.innerHTML,/Session → Sign in/);
    assert.match(s.content.innerHTML,/data-op="account"/);
    assert.match(s.content.innerHTML,/data-op="portal"/);
    assert.doesNotMatch(s.content.innerHTML,/Exercise code/);
    await s.click('account');
    await s.click('portal');
    assert.deepEqual(s.calls,[]);
    assert.deepEqual(s.actions,['close',['account','account'],'public-safety-portal']);
  });

  test(app+' never labels an unavailable desk list as empty or resumes training on error',async t=>{
    let fail=true;
    const s=fixture(t,()=>fail?{error:'Internal detail'}:{desks:[]},{office,initial:{[key]:'saved'}});
    assert.match(s.status.textContent,/Loading your desks/);
    assert.doesNotMatch(s.content.innerHTML,/No desks/);
    await s.ready;
    assert.match(s.status.textContent,/Couldn’t load/);
    assert.doesNotMatch(s.status.textContent,/Internal detail/);
    assert.match(s.content.innerHTML,/>Retry</);
    assert.doesNotMatch(s.content.innerHTML,/No desks|Training exercise|synthetic-staff/);
    fail=false;
    await s.click('retry-desks');
    assert.equal(s.status.textContent,'');
    assert.match(s.content.innerHTML,/No desks assigned/);
    assert.match(s.content.innerHTML,/>Check again</);
    assert.doesNotMatch(s.content.innerHTML,/synthetic-staff/);
    const button=new Element(),id=new Element();
    button.nextElementSibling=id;id.hidden=true;
    await s.click('account-id',button);
    assert.equal(id.textContent,owner);
    assert.equal(button.attrs['aria-expanded'],'true');
    await s.click('account-id',button);
    assert.ok(id.hidden && !id.textContent);
    assert.deepEqual(s.calls.map(x=>x[0]),['desks','desks']);
    assert.equal(s.storage.get(key),'saved');
  });

  test(app+' lost shift read stops queued changes through retry and reconnect',async t=>{
    const initial={[outboxKey]:queued,[key+'.operations.'+(office?'officer':'dispatcher')]:exercise};
    const s=fixture(t,op=>{
      if(op==='desks')return {desks:[seat]};
      throw Error('Interrupted');
    },{office,initial});
    await s.ready;
    assert.match(s.status.textContent,/Couldn’t open this shift/);
    assert.match(s.content.innerHTML,/>Retry</);
    await s.poll();
    await s.click('retry-desks');
    window.dispatchEvent(new Event('online'));
    await s.poll();
    assert.match(s.content.innerHTML,/Workshop · Tester · officer · training/);
    assert.match(s.content.innerHTML,/On duty/);
    assert.equal(s.storage.get(outboxKey),queued);
    assert.deepEqual(s.calls,[
      ['desks',{resource:'police-operations'}],
      ['desk-command',{resource:'police-operations',exercise,command:{action:'Read'}}],
      ['desks',{resource:'police-operations'}]
    ]);
  });

  test(app+' list retry is single flight and does not select an old desk',async t=>{
    let attempts=0;
    const retry=Promise.withResolvers();
    const s=fixture(t,()=>{if(++attempts===1)throw Error('Disconnected');return retry.promise;},
      {office,initial:{[key+'.target']:JSON.stringify({exercise,field:'call',id:3}),[outboxKey]:queued}});
    await s.ready;
    const pending=s.click('retry-desks');
    await s.click('retry-desks');
    assert.match(s.status.textContent,/Loading/);
    retry.resolve({desks:[seat,{...seat,actor:'Other app',role:office?'guard':'clerk'}]});
    await pending;
    assert.equal(attempts,2);
    assert.doesNotMatch(s.content.innerHTML,/Other app/);
    assert.match(s.content.innerHTML,/data-op="named-desk"/);
    assert.equal(s.storage.get(outboxKey),queued);
  });
}

test('an account switch during lookup does not display the old roster',async t=>{
  const pending=Promise.withResolvers();
  const s=fixture(t,()=>pending.promise);
  await new Promise(resolve=>setImmediate(resolve));
  s.auth.public.sub='next';
  pending.resolve({desks:[seat]});
  await s.ready;
  assert.match(s.content.textContent,/account changed/);
  assert.doesNotMatch(s.content.innerHTML,/Workshop|synthetic-staff/);
  await s.click('retry-desks');
  assert.equal(s.calls.length,1);
});

test('localhost retains explicit exercise access',async t=>{
  const s=fixture(t,null,{guest:true,local:true});
  await s.ready;
  assert.match(s.content.innerHTML,/Exercise code/);
  assert.deepEqual(s.actions,[]);
});

test('training limits apply to the form and administrative submits do not trigger desk commands',async t=>{
  for(const trainingOnly of [true,false]){
    const s=fixture(t,()=>({desks:[]}),{admin:{admin:true,trainingOnly}});
    await s.ready;
    const panel=s.root.children[3];
    assert.equal(panel.hidden,false);
    assert.match(panel.innerHTML,/<option>training<\/option>/);
    assert.equal(panel.innerHTML.includes('<option>operational</option>'),!trainingOnly);
    assert.equal(panel.children.length,1);
    await s.root.events.submit({target:new Element()});
    assert.deepEqual(s.calls.map(x=>x[0]).sort(),['admin-status','desks']);
  }
});

async function notices(t, {confirm, read}={}) {
  const sample={exercise:{name:'Notices',profile:'Fictional'},actor:'Example',role:'clerk',mode:'training'};
  let number=0;
  const s=fixture(t,async(op,args)=>{
    if (op==='desks') return {desks:[{...seat,role:'clerk'}]};
    assert.equal(op,'desk-command');
    assert.deepEqual(args.command,{action:'Read'});
    number++;
    if (read) await read(number);
    return {...sample,number};
  },{office:true,confirm,render:(data,selection)=>{
    selection.report??=21;
    return [data.number,selection.search,selection.report,selection.call].join('|');
  }});
  await s.ready;
  await s.click('named-desk');
  const input=(name,value)=>{
    const target={name,value,closest:q=>q==='[data-navigation]' && name!=='body'};
    s.root.events.input({target});
    return target;
  };
  return {...s,input,change:target=>s.root.events.change({target})};
}

test('Records filters and Clear search do not suspend the next automatic read',async t=>{
  const s=await notices(t);
  await s.change(s.input('search','park'));
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'1|park|21|');
  await s.poll();
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'2|park|21|');
  await s.click('clear-search');
  await s.change(s.input('report','32'));
  await s.change(s.input('call','902'));
  await s.poll();
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'3||32|902');
});

test('Records keeps the same form on cancelled search, clear, selector changes and refresh',async t=>{
  const prompts=[];
  const s=await notices(t,{confirm:(message,options)=>{
    prompts.push({message,options});
    return false;
  }});
  await s.change(s.input('search','park'));
  s.input('body','Unfinished bulletin');
  s.content.innerHTML='unsaved form';
  for (const [name,value,prior] of [['search','bulletin','park'],['report','32','21'],['call','902','']]) {
    const field=s.input(name,value);
    await s.change(field);
    assert.equal(field.value,prior);
  }
  await s.click('clear-search');
  await s.click('refresh');
  await s.poll();
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'unsaved form');
  assert.equal(prompts.length,5);
  for (const {message,options} of prompts) {
    assert.match(message,/unsaved form edits/);
    assert.equal(options.cancelLabel,'Keep editing');
    assert.equal(options.confirmLabel,'Discard changes');
    assert.equal(options.signal.aborted,false);
  }
  assert.deepEqual(s.calls.map(c=>c[0]),['desks','desk-command']);
});

test('Records applies the chosen filter once after explicit discard and resumes polling',async t=>{
  let count=0;
  const s=await notices(t,{confirm:async()=>{count++;return true;}});
  s.input('body','Unfinished bulletin');
  await s.change(s.input('search','sign'));
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'1|sign|21|');
  await s.poll();
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'2|sign|21|');
  await s.click('clear-search');
  assert.equal(count,1);
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'2||21|');
});

test('Records never applies a pending discard after a newer edit or account change',async t=>{
  let answer;
  const s=await notices(t,{confirm:()=>new Promise(resolve=>{answer=resolve;})});
  s.input('body','First note');
  s.content.innerHTML='unsaved form';
  const first=s.change(s.input('search','one'));
  s.input('body','Newer note');
  answer(true);
  await first;
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'unsaved form');
  const second=s.change(s.input('search','two'));
  s.auth.public.sub='another';
  answer(true);
  await second;
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'unsaved form');
  assert.equal(s.calls.length,2);
});

test('Records ignores delayed automatic and manual reads after a newer input',async t=>{
  let resolve,signal;
  const s=await notices(t,{read:n=>n===1 ? undefined : new Promise(r=>{resolve=r;signal();})});
  const started=new Promise(r=>{signal=r;});
  const old=s.poll();
  await started;
  await s.change(s.input('search','park'));
  resolve();
  await old;
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'1|park|21|');
  const reading=new Promise(r=>{signal=r;});
  const next=s.click('refresh');
  await reading;
  s.input('body','Keep this note');
  s.content.innerHTML='unsaved form';
  resolve();
  await next;
  await s.poll();
  assert.equal(s.calls.length,4);
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'unsaved form');
});

test('Records does not discard a real edit without a confirmation control',async t=>{
  const s=await notices(t);
  s.input('body','Unfinished bulletin');
  await s.change(s.input('search','park'));
  assert.equal(s.content.innerHTML.split('</nav>').at(-1),'1||21|');
  assert.match(s.status.textContent,/Finish editing/);
});
