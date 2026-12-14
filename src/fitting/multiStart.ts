/**
 * Independent physical multi-start execution.
 *
 * The multi-start fits of one physical model are mutually independent: each start's inputs are fixed
 * before the first one runs. `optimizePhysicalStart` is the single implementation of one start's
 * Levenberg–Marquardt run. It is executed either in-process (sequentially, the original behaviour; used
 * in Node tests and wherever Workers are unavailable) or inside a pool of Dedicated Workers
 * (`PhysicalStartPool`). Both paths run the very same function on the very same inputs, so their
 * results are identical; the pool only changes which thread runs it.
 */
import type {Ambient,EllipsometryDataPoint,Layer,Substrate} from '../types/ellipsometry';
import {calculatePoint,stackParameterValues} from '../solver/calculator';
import {measurementResidual,type FitObjective} from './measurementObjective';
import {optimizeBoundedLM as runBoundedLM,type OptimizationVariable,type OptimizerResult} from './optimizer';
import {optimizeWithSubstrateOxide} from './oxideFit';

/** Bounded LM with the Automatic workflow's objective/safety/oxide wrappers (shared by every physical fit). */
export function createBoundedLM(settings:{useNcs:boolean;numericalSafety:()=>boolean;fitOxide:boolean;substrate:Substrate}):typeof runBoundedLM {
  return (variables,residual,options)=>{
    const withObjective=settings.useNcs?{...options,isAngularResidual:()=>false}:options;
    const safe=settings.numericalSafety()?{...withObjective,numericalSafety:true}:withObjective;
    return settings.fitOxide?optimizeWithSubstrateOxide(settings.substrate,variables,residual,safe??{}):runBoundedLM(variables,residual,safe);
  };
}

/** Everything one start needs. Plain data only, so it can cross a Worker boundary. */
export interface PhysicalStartTask {
  cModelId:string;
  primaryLayerIndex:number;
  ambient:Ambient;
  substrate:Substrate;
  fitOxide:boolean;
  startLayers:Layer[];
  activeVars:OptimizationVariable[];
  points:EllipsometryDataPoint[];
  weights:number[];
  objective:FitObjective;
  useNcs:boolean;
  numericalSafety:boolean;
  maxIterations:number;
  tolerance:number;
}
export interface PhysicalStartResult {
  optRes:OptimizerResult;
  /** The start's layers as left by the optimizer (before the caller writes the final parameters back). */
  startLayers:Layer[];
  oxideThicknessNm?:number;
  /** Number of optimizer iteration callbacks, for the workflow's total-iteration counter. */
  iterationCount:number;
}
export interface PhysicalStartHooks {
  shouldStop?:()=>boolean;
  /** Called on every optimizer iteration (in a Worker: only for iterations the caller reports). */
  onIteration?:(iteration:number,cost:number,weightedCost:number|undefined,thicknessNm:number)=>void;
}

export async function optimizePhysicalStart(task:PhysicalStartTask,hooks:PhysicalStartHooks={}):Promise<PhysicalStartResult> {
  const {cModelId,primaryLayerIndex,ambient,substrate,startLayers,points}=task;
  let iterationCount=0;
  const optimize=createBoundedLM({useNcs:task.useNcs,numericalSafety:()=>task.numericalSafety,fitOxide:task.fitOxide,substrate});
  const residualFn=(params:number[])=>{
    startLayers[primaryLayerIndex].thickness=params[0];
    let vIdx=1;
    for(const [pKey,pVal] of Object.entries(startLayers[primaryLayerIndex].parameters)) {
      if(pVal.fit)startLayers[primaryLayerIndex].parameters[pKey].current=params[vIdx++];
    }
    // Physical constraint: for Tauc-Lorentz, enforce E0 > Eg + 0.1
    if(cModelId==='tauc_lorentz'&&startLayers[primaryLayerIndex].parameters['Eg']&&startLayers[primaryLayerIndex].parameters['E0']) {
      const egVal=startLayers[primaryLayerIndex].parameters['Eg'].current;
      if(startLayers[primaryLayerIndex].parameters['E0'].current<=egVal+0.08)startLayers[primaryLayerIndex].parameters['E0'].current=egVal+0.1;
    }
    const residuals:number[]=[];
    const values=stackParameterValues(startLayers,substrate);
    for(const pt of points) {
      const calc=calculatePoint(ambient,startLayers,substrate,pt.wavelength,pt.aoi,values);
      residuals.push(...measurementResidual(calc.psiDeg,calc.deltaDeg,pt,task.objective));
    }
    return residuals;
  };
  const optRes=await optimize(task.activeVars,residualFn,{
    residualWeights:task.weights,
    // Same relative ftol (dimensionless), normalized-u xtol, cost-relative gtol fit NCS.
    // Stop on convergence, with 4× legacy iteration safety cap; LM itself is unchanged.
    maxIterations:task.maxIterations,
    tolerance:task.tolerance,
    shouldStop:hooks.shouldStop,
    onIteration:(iter,cost,_prev,_params,_raw,_reg,weightedCost)=>{
      iterationCount++;
      hooks.onIteration?.(iter,cost,weightedCost,startLayers[primaryLayerIndex].thickness);
    },
  });
  return {optRes,startLayers,...(task.fitOxide?{oxideThicknessNm:substrate.oxide!.thicknessNm}:{}),iterationCount};
}

/* ---------------------------------------------------------------------------------------------- */
/* Worker pool                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

/** Minimal Worker surface used by the pool (a DOM Worker, or an adapter around another worker API). */
export interface StartWorkerLike {
  postMessage(message:unknown):void;
  terminate():void;
  onmessage:((event:{data:unknown})=>void)|null;
  onerror:((event:unknown)=>void)|null;
  onmessageerror?:((event:unknown)=>void)|null;
}
export type StartWorkerFactory=()=>StartWorkerLike;

export type StartWorkerRequest={type:'task';id:number;task:PhysicalStartTask};
export type StartWorkerResponse=
  |{type:'progress';id:number;iteration:number;cost:number;weightedCost:number|undefined;thicknessNm:number}
  |{type:'result';id:number;result:PhysicalStartResult}
  |{type:'error';id:number;name:string;message:string};

/** Worker-side message handler; shared by the browser worker entry and any test adapter. */
export async function handleStartWorkerRequest(request:StartWorkerRequest,post:(response:StartWorkerResponse)=>void):Promise<void> {
  try {
    const result=await optimizePhysicalStart(request.task,{
      // Progress is reported every fourth iteration, exactly as the in-process path does.
      onIteration:(iteration,cost,weightedCost,thicknessNm)=>{if(iteration%4===0)post({type:'progress',id:request.id,iteration,cost,weightedCost,thicknessNm});},
    });
    post({type:'result',id:request.id,result});
  } catch(error) {
    const e=error instanceof Error?error:new Error(String(error));
    post({type:'error',id:request.id,name:e.name,message:e.message});
  }
}

/** Pool size rule: max(1, min(hardwareConcurrency − 1, number of starts)). */
export function startPoolSize(starts:number,hardwareConcurrency=(globalThis as {navigator?:{hardwareConcurrency?:number}}).navigator?.hardwareConcurrency):number {
  return Math.max(1,Math.min((hardwareConcurrency??1)-1,starts));
}

/** Browser factory (nested Dedicated Worker); undefined where Workers are unavailable (Node tests, old browsers). */
export function browserStartWorkerFactory():StartWorkerFactory|undefined {
  if(typeof Worker==='undefined')return undefined;
  return ()=>new Worker(new URL('../workers/multistart.worker.ts',import.meta.url),{type:'module'}) as unknown as StartWorkerLike;
}

/** Raised when the pool itself cannot run (worker failed to load/crashed): callers fall back to in-process. */
export class StartPoolUnavailableError extends Error {
  constructor(message:string){super(message);this.name='StartPoolUnavailableError';}
}
export class StartPoolCancelledError extends Error {
  constructor(){super('使用者中止擬合');this.name='StartPoolCancelledError';}
}

interface Pending {
  task:PhysicalStartTask;
  resolve:(result:PhysicalStartResult)=>void;
  reject:(error:Error)=>void;
  onProgress?:NonNullable<PhysicalStartHooks['onIteration']>;
}

export class PhysicalStartPool {
  private readonly workers:StartWorkerLike[]=[];
  private readonly idle:StartWorkerLike[]=[];
  private readonly queue:number[]=[];
  private readonly pending=new Map<number,Pending>();
  private readonly running=new Map<StartWorkerLike,number>();
  private nextId=0;
  private disposed=false;
  private failure:Error|null=null;
  private timer:ReturnType<typeof setInterval>|undefined;

  constructor(private readonly factory:StartWorkerFactory,readonly size:number,private readonly shouldStop?:()=>boolean) {
    // Cancellation is also observed while the caller is only awaiting results.
    if(shouldStop)this.timer=setInterval(()=>{if(!this.disposed&&shouldStop())this.abort(new StartPoolCancelledError());},100);
  }

  /** Queue one start; resolves with that start's result. Starts are dispatched to workers in submission order. */
  submit(task:PhysicalStartTask,onProgress?:Pending['onProgress']):Promise<PhysicalStartResult> {
    if(this.disposed)return Promise.reject(this.failure??new StartPoolCancelledError());
    const id=this.nextId++;
    const promise=new Promise<PhysicalStartResult>((resolve,reject)=>{
      this.pending.set(id,{task,resolve,reject,onProgress});
      this.queue.push(id);
      this.pump();
    });
    // Callers await results in order; a failure of the pool rejects every submission, so the ones not (yet)
    // awaited must not surface as unhandled rejections.
    promise.catch(()=>undefined);
    return promise;
  }

  private spawn():StartWorkerLike|undefined {
    if(this.workers.length>=this.size)return undefined;
    let worker:StartWorkerLike;
    try {worker=this.factory();} catch(error) {this.abort(new StartPoolUnavailableError('Worker unavailable: '+String(error)));return undefined;}
    worker.onmessage=event=>this.onMessage(worker,event.data as StartWorkerResponse);
    worker.onerror=event=>this.abort(new StartPoolUnavailableError('Worker failed: '+((event as {message?:string})?.message??String(event))));
    worker.onmessageerror=()=>this.abort(new StartPoolUnavailableError('Worker message could not be decoded'));
    this.workers.push(worker);
    return worker;
  }

  private pump():void {
    while(!this.disposed&&this.queue.length) {
      const worker=this.idle.pop()??this.spawn();
      if(!worker)return;
      const id=this.queue.shift()!;
      this.running.set(worker,id);
      try {worker.postMessage({type:'task',id,task:this.pending.get(id)!.task} satisfies StartWorkerRequest);}
      catch(error) {this.abort(new StartPoolUnavailableError('Cannot transfer start input: '+String(error)));return;}
    }
  }

  private onMessage(worker:StartWorkerLike,response:StartWorkerResponse):void {
    if(this.disposed)return;
    const entry=this.pending.get(response.id);
    if(!entry)return;
    if(response.type==='progress') {entry.onProgress?.(response.iteration,response.cost,response.weightedCost,response.thicknessNm);return;}
    this.pending.delete(response.id);this.running.delete(worker);this.idle.push(worker);
    if(response.type==='result')entry.resolve(response.result);
    else {const error=new Error(response.message);error.name=response.name;entry.reject(error);}
    this.pump();
  }

  private abort(error:Error):void {
    if(this.disposed)return;
    this.failure=error;
    this.dispose();
  }

  /** Terminate every worker. Pending submissions reject with the failure (or a cancellation error). */
  dispose():void {
    const wasDisposed=this.disposed;
    this.disposed=true;
    if(this.timer!==undefined)clearInterval(this.timer);
    for(const worker of this.workers) {try {worker.terminate();} catch {/* already gone */}}
    this.workers.length=0;this.idle.length=0;this.queue.length=0;this.running.clear();
    if(!wasDisposed) {
      const error=this.failure??new StartPoolCancelledError();
      for(const entry of this.pending.values())entry.reject(error);
      this.pending.clear();
    }
  }
}
