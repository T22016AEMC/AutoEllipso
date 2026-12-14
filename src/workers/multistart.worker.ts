/// <reference lib="webworker" />
/**
 * Nested Dedicated Worker for the physical multi-start pool (see src/fitting/multiStart.ts).
 * Runs one start per `task` message with exactly the same code as the in-process path.
 */
import {handleStartWorkerRequest,type StartWorkerRequest} from '../fitting/multiStart';
const scope=self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage=(event:MessageEvent<StartWorkerRequest>)=>{
  if(event.data?.type==='task')void handleStartWorkerRequest(event.data,response=>scope.postMessage(response));
};
