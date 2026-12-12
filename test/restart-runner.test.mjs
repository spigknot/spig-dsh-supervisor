import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

function fixture(statuses, { direct = false, managed } = {}) {
  const events = [], phases = [], values = new Map(); let clock = 0;
  const storage = { getItem:k=>values.get(k)??null, setItem:(k,v)=>values.set(k,v), removeItem:k=>values.delete(k) };
  const window = { localStorage:storage, location:{origin:'http://taguai:3080',href:'http://taguai:3080/?view=chat#current',replace:url=>events.push(['navigate',url])} };
  const context = vm.createContext({window, crypto:globalThis.crypto, URL, AbortSignal, console:{info(){}}, fetch:async path=>{
    const state=statuses.shift();
    return path==='/__dsh_restart_status' && state ? {ok:true,json:async()=>state} : {ok:false};
  },setTimeout:()=>0, clearTimeout(){}});
  const read = name=>readFileSync(new URL(`../src/client/${name}.js`,import.meta.url),'utf8');
  vm.runInContext(read('restart-policy').replace(/^export /gm,'')+'\n'+read('supervisor-client')+'\nglobalThis.client = createSupervisorClient(()=>({}));',context);
  if (direct) window.location.href = 'http://127.0.0.1:45678/';
  const call = async (_route, method) => {
    events.push(['rpc', method]);
    if (method === 'spig-supervisor.querySupervisor') return { ok: true, value: { managed } };
    throw new Error('connection closed');
  };
  const runner = context.client.createRestartRunner({connection:{rpc:{call}}, t:k=>k, onPhase:phase=>phases.push(phase), onError:e=>events.push(['error',e]), onDone(){}, isCancelled:()=>true, nowMs:()=>clock, wait:async ms=>{clock+=ms;}, surface:()=>({update(){},close(){}})});
  return {events,runner,values,phases};
}
test('direct hosts use the management query and never send restart without a bridge', async () => {
  for (const managed of [false, true, undefined]) {
    const { runner, events } = fixture([], { direct: true, managed });
    const result = await runner.run();
    assert.equal(result.started, managed === false);
    assert.deepEqual(events.filter(([kind]) => kind === 'rpc'), [['rpc', 'spig-supervisor.querySupervisor']]);
    if (managed === false) assert.equal(result.mode, 'unmanaged');
    else assert.equal(result.reason, 'restartProtocolMissing');
  }
});

const state = generation=>({protocol:1,generation,ready:true});
const old = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const next = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('lost RPC plus unmount waits for a new generation without sending a second restart',async()=>{
  const {runner,events,values,phases}=fixture([state(old),state(old),null,state(next)]);
  await runner.run();
  assert.deepEqual(phases, ['restartRestarting', 'restartUnconfirmed', 'restartOpening']);
  assert.deepEqual(events.map(([name])=>name),['rpc','navigate']);
  const url = new URL(events[1][1]);
  assert.equal(url.searchParams.get('view'),'chat');
  assert.equal(url.hash,'#current');
  assert.ok(url.searchParams.get('_dsh_resume').includes(next));
  assert.ok(values.size,'joining marker survives navigation until actual UI readiness');
});

test('an unrecognized proxy never causes a blind navigation',async()=>{
  const {runner,events}=fixture([]);
  await runner.run();
  assert.deepEqual(events.map(([name])=>name),['error']);
});
