import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { RoomPluginContext } from "../../apps/game-server/src/plugins/RoomPluginContext.js";
import { GameLoader } from "../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../apps/game-server/src/plugins/PluginValidator.js";
import { GameWorker } from "../../apps/game-server/src/workers/GameWorker.js";
import { BusKind } from "../../apps/game-server/src/bus/busSchema.js";
import { MemoryGameStateRepo } from "../../packages/data/memory/MemoryGameStateRepo.js";
import { AsyncMoveProcessor } from "../../apps/game-server/src/async/AsyncMoveProcessor.js";

const source = `var ConsoleGame = (() => {
  let moduleCalls = 0;
  return { actionSchema: { safeParse(p) { if(p.loop) while(true){}; return { success: true, data: p }; } },
    default: class {
      calls = 0;
      getExecutionModel() { return 'sync_state'; }
      getInitialState(players) { globalThis.roomMarker = players[0]; return { players, count: 0 }; }
      applyAction(state, action) {
        if(action.payload.loopHook) while(true){};
        if(action.payload.invalid) {const e = new Error('illegal');e.name='InvalidActionError';throw e;}
        return { newState: {...state, count: state.count + 1}, events: [{type:'COUNTERS', data:[++moduleCalls, ++this.calls]}] };
      }
      checkWinCondition() { return { ended: false }; }
      getPlayerView(state) { return {...state, marker: globalThis.roomMarker}; }
      getLegalActions() { return [{add:1}]; }
      onPlayerConnectionChange() { return null; }
    }
  };
})();`;

test("fresh realm separates instance fields, module globals, globalThis and JSON references", () => {
  const script = new vm.Script(source);
  const a = new RoomPluginContext(script), b = new RoomPluginContext(script);
  try {
    const state = a.plugin.getInitialState(["a", "b"]);
    b.plugin.getInitialState(["c", "d"]);
    const move = c => c.plugin.applyAction(state, { payload: {} }, "a");
    assert.deepEqual(move(a).events[0].data, [1, 1]);
    assert.deepEqual(move(a).events[0].data, [2, 2]);
    assert.deepEqual(move(b).events[0].data, [1, 1]);
    assert.equal(a.plugin.getPlayerView(state).marker, "a");
    assert.equal(b.plugin.getPlayerView(state).marker, "c");
    state.players[0] = "changed";
    assert.deepEqual(b.plugin.getLegalActions(state), [{ add: 1 }]);
    assert.throws(() => a.plugin.applyAction(state, { payload: { invalid: true } }), e => e.name === "InvalidActionError");
  } finally { a.dispose(); b.dispose(); }
  assert.throws(() => a.plugin.getExecutionModel(), e => e.code === "E6016");
});

test("schema refinements and every hook execute inside the timeout boundary", () => {
  for (const call of [c => c.actionSchema.safeParse({ loop: true }), c => c.plugin.applyAction({}, { payload: { loopHook: true } })]) {
    const c = new RoomPluginContext(new vm.Script(source), { timeoutMs: 20 });
    assert.throws(() => call(c), e => e.code === "E6015");
    assert.throws(() => c.plugin.getExecutionModel(), e => e.code === "E6016");
  }
  const c = new RoomPluginContext(new vm.Script(source));
  try { assert.equal(c.run("typeof process + ':' + typeof require"), "undefined:undefined"); }
  finally { c.dispose(); }
});

test("one worker hosts separate contexts, restores state with a fresh context, and disposes on shutdown/failure", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "room-context-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), source);
  const id = "11111111-1111-4111-8111-111111111111";
  const manifest = { executionModel: "sync_state", playerConfig: { minPlayers: 2, maxPlayers: 2 } };
  const loader = new GameLoader({ getGame: async () => ({ latestVersion: "1.0.0", versions: { "1.0.0": { manifest, serverEntry: "server/index.js" } } }) }, root, new PluginValidator());
  const snapshots = new MemoryGameStateRepo();
  function setup() {
    const handlers = {}, events = [];
    const bus = { on: (k, fn) => { handlers[k] = fn; }, start: async () => {}, stop: async () => {}, publish: async (_ch, kind, data) => events.push({kind,...data}) };
    const worker = new GameWorker({bus, workerId:"w0", mainChannel:"main", gameLoader:loader,snapshotRepo:snapshots});
    return {worker,handlers,events};
  }
  const first = setup(); await first.worker.start(); t.after(() => first.worker.stop());
  const assign = (h, roomId, restore = false) => h[BusKind.ASSIGN_ROOM]({roomId,payload:{gameId:id,playerIds:["a","b"],restore}});
  await assign(first.handlers,"one"); await assign(first.handlers,"two");
  const one = first.worker.rooms.get("one"), two = first.worker.rooms.get("two");
  assert.notEqual(one.game.plugin, two.game.plugin);
  await first.handlers[BusKind.ACTION]({roomId:"one",userId:"a",payload:{sequence:1,actionId:"a1",payload:{}}});
  assert.equal(one.state.count,1); assert.equal(two.state.count,0);
  await first.worker.stop();
  assert.throws(()=>one.game.plugin.getExecutionModel(),e=>e.code==="E6016");
  const second=setup();await second.worker.start();t.after(()=>second.worker.stop());
  await assign(second.handlers,"one",true); await assign(second.handlers,"two",true);
  assert.equal(second.worker.rooms.get("one").state.count,1);
  await second.handlers[BusKind.ACTION]({roomId:"one",userId:"a",payload:{sequence:2,actionId:"a2",payload:{loop:true}}});
  assert.equal(second.worker.rooms.has("one"),false);
  assert.equal(second.worker.rooms.has("two"),true);
  assert.equal(second.worker.rooms.get("two").snapshot("b").view.count,0);
});

test("async contexts are disposed after success, rejected moves, view and timeout operations", async () => {
  let opened=0,closed=0;
  const loader={get:async()=>{opened++;return {version:"1.0.0",manifest:{executionModel:"async",playerConfig:{minPlayers:2,maxPlayers:2}},
    plugin:{getInitialState:()=>({n:0}),getPlayerView:s=>s,applyAction:()=>{throw Object.assign(new Error("illegal"),{name:"InvalidActionError"});}},
    validatePayload:p=>({valid:true,data:p}),dispose:()=>closed++};}};
  const p=new AsyncMoveProcessor({gameLoader:loader});
  await p.createMatch({userId:"a",gameId:"game",playerIds:["a","b"]});
  const match={matchId:"m",gameId:"game",gameVersion:"1.0.0",playerIds:["a","b"],resignedIds:[],winnerIds:[],status:"active",version:0,currentTurnUserId:"a",state:{n:0}};
  await assert.rejects(p.applyMove({userId:"a",match,move:{},expectedVersion:0}),e=>e.code==="E3007");
  await p.view({userId:"a",match}); await p.timeout({match,now:1});
  assert.equal(opened,4);assert.equal(closed,opened);
});

test("sandbox-required catalog entries cannot silently use the context-only backend",async()=>{
  const loader=new GameLoader({getGame:async()=>({trustLevel:"sandboxed",latestVersion:"1.0.0",versions:{"1.0.0":{
    manifest:{executionModel:"sync_state"},serverEntry:"server/index.js"}}})},".",new PluginValidator());
  await assert.rejects(loader.get("untrusted"),e=>e.code==="E6005");
});
