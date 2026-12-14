// Multi-start pool behaviour with an in-thread fake worker: size rule, ordering, dynamic dispatch, cancel, failure signal.
import assert from 'node:assert/strict';
import {PhysicalStartPool,startPoolSize,StartPoolUnavailableError,StartPoolCancelledError,type StartWorkerLike,type StartWorkerRequest,type PhysicalStartTask} from '../src/fitting/multiStart';
const results:string[]=[];const ok=(n:string)=>{results.push(n);console.log('PASS',n);};
const task=(i:number)=>({cModelId:'x',primaryLayerIndex:i} as unknown as PhysicalStartTask);
class Fake implements StartWorkerLike {
  static all:Fake[]=[];onmessage:StartWorkerLike['onmessage']=null;onerror:StartWorkerLike['onerror']=null;terminated=false;handled:number[]=[];
  constructor(private delay:(i:number)=>number,private mode:'ok'|'crash'='ok'){Fake.all.push(this);}
  postMessage(m:unknown){const r=m as StartWorkerRequest;this.handled.push(r.task.primaryLayerIndex);
    if(this.mode==='crash'){setTimeout(()=>this.onerror?.({message:'boom'}),1);return;}
    setTimeout(()=>{if(this.terminated)return;this.onmessage?.({data:{type:'progress',id:r.id,iteration:4,cost:1,weightedCost:1,thicknessNm:5}});
      this.onmessage?.({data:{type:'result',id:r.id,result:{optRes:{iterations:r.task.primaryLayerIndex},startLayers:[],iterationCount:r.task.primaryLayerIndex}}});},this.delay(r.task.primaryLayerIndex));}
  terminate(){this.terminated=true;}
}
assert.equal(startPoolSize(24,14),13);assert.equal(startPoolSize(24,2),1);assert.equal(startPoolSize(24,1),1);assert.equal(startPoolSize(5,64),5);assert.equal(startPoolSize(24,null as unknown as number),1);ok('pool size = max(1,min(hc-1,starts))');
{ // results map to the right start regardless of completion order; at most `size` workers
  Fake.all=[];const pool=new PhysicalStartPool(()=>new Fake(i=>(10-i)*3),3);const prog:number[]=[];
  const ps=Array.from({length:10},(_,i)=>pool.submit(task(i),()=>prog.push(i)));const rs=await Promise.all(ps);
  assert.deepEqual(rs.map(r=>r.iterationCount),[0,1,2,3,4,5,6,7,8,9]);assert.equal(Fake.all.length,3);assert.equal(prog.length,10);pool.dispose();assert.ok(Fake.all.every(w=>w.terminated));ok('ordered results, dynamic dispatch on 3 workers, dispose terminates all');
}
{ // cancellation via shouldStop terminates all workers and rejects pending
  Fake.all=[];let stop=false;const pool=new PhysicalStartPool(()=>new Fake(()=>1000),4,()=>stop);const ps=Array.from({length:8},(_,i)=>pool.submit(task(i)));
  setTimeout(()=>{stop=true;},150);const settled=await Promise.allSettled(ps);
  assert.ok(settled.every(s=>s.status==='rejected'&&(s as PromiseRejectedResult).reason instanceof StartPoolCancelledError&&/使用者中止/.test((s as PromiseRejectedResult).reason.message)));assert.ok(Fake.all.every(w=>w.terminated));ok('shouldStop → all workers terminated, all submissions rejected with 使用者中止擬合');
}
{ // worker crash → StartPoolUnavailableError (caller falls back to in-process)
  Fake.all=[];const pool=new PhysicalStartPool(()=>new Fake(()=>1,'crash'),2);const ps=Array.from({length:4},(_,i)=>pool.submit(task(i)));const settled=await Promise.allSettled(ps);
  assert.ok(settled.every(s=>s.status==='rejected'&&(s as PromiseRejectedResult).reason instanceof StartPoolUnavailableError));assert.ok(Fake.all.every(w=>w.terminated));ok('worker failure → StartPoolUnavailableError for all, workers terminated');
}
{ // factory throwing
  const pool=new PhysicalStartPool(()=>{throw new Error('no worker');},2);await assert.rejects(pool.submit(task(0)),StartPoolUnavailableError);ok('factory failure → StartPoolUnavailableError');
}
console.log(JSON.stringify({passed:results.length,results}));
