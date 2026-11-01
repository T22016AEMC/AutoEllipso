import type {AutomaticExecution,EllipsometryDataPoint,EllipsometryProject,FittingConfig,Layer,Ambient,Substrate} from '../types/ellipsometry';
import {normalizeDeltaDeg} from '../solver/ellipsometricAngles';
import {BUILD_COMMIT} from '../version';

function measurementValues(points:EllipsometryDataPoint[]) {
  return points.map(p=>[p.wavelength,p.aoi,p.psiExp,normalizeDeltaDeg(p.deltaExp),p.psiSigma??null,p.deltaSigma??null,p.weight??null]);
}
export async function captureAutomaticExecution(input:{ambient:Ambient;layers:Layer[];substrate:Substrate;points:EllipsometryDataPoint[];config:FittingConfig;targetModelId:string;selectedAois:number[];fitRangeNm:[number,number];startingRange:AutomaticExecution['startingRange']}):Promise<AutomaticExecution> {
  const bytes=new TextEncoder().encode(JSON.stringify(measurementValues(input.points))),digest=await crypto.subtle.digest('SHA-256',bytes);
  return {startedAt:new Date().toISOString(),buildCommit:BUILD_COMMIT,fittingConfig:structuredClone(input.config),
    selectedAois:[...input.selectedAois],fitRangeNm:input.fitRangeNm,startingRange:structuredClone(input.startingRange),
    ambient:structuredClone(input.ambient),initialLayers:structuredClone(input.layers),substrate:structuredClone(input.substrate),targetModelId:input.targetModelId,
    inputDataHash:{algorithm:'SHA-256',canonicalization:'ordered wavelength/AOI/Psi/normalized Delta/sigmas/weight; excludes calculated fields and display IDs',value:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')}};
}

export function changedFitInputs(previous:EllipsometryProject,next:EllipsometryProject):string[] {
  const changes:string[]=[];
  const compare=(path:string,a:unknown,b:unknown)=>{
    if(path==='fittingConfig.engineeringTargetMse')return; // Comparison-only setting, not an optimizer input.
    if(JSON.stringify(a)===JSON.stringify(b))return;
    if(path==='layers'&&Array.isArray(a)&&Array.isArray(b)) {
      for(let i=0;i<Math.max(a.length,b.length);i++)compare(path+'.'+i,a[i],b[i]);
      return;
    }
    if(a&&b&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b)) {
      const av=a as Record<string,unknown>,bv=b as Record<string,unknown>;
      for(const key of new Set([...Object.keys(av),...Object.keys(bv)]))compare(path+'.'+key,av[key],bv[key]);
    } else changes.push(path);
  };
  compare('project.id',previous.id,next.id);
  compare('ambient',previous.ambient,next.ambient);compare('layers',previous.layers,next.layers);
  compare('substrate',previous.substrate,next.substrate);compare('fittingConfig',previous.fittingConfig,next.fittingConfig);
  compare('experimentData.points',measurementValues(previous.experimentData?.points??[]),measurementValues(next.experimentData?.points??[]));
  compare('experimentData.filename',previous.experimentData?.filename,next.experimentData?.filename);
  compare('experimentData.importedAt',previous.experimentData?.importedAt,next.experimentData?.importedAt);
  compare('expert.smoothing',previous.expert?.smoothing,next.expert?.smoothing);
  return changes;
}
/** Retain one historical Automatic result for audit only; it never becomes the active result again. */
export function invalidateFit(previous:EllipsometryProject,next:EllipsometryProject,reasons=changedFitInputs(previous,next)):EllipsometryProject {
  if(previous.id!==next.id||!reasons.length||next.fittingResult&&next.fittingResult!==previous.fittingResult)return next;
  const record=next.automaticFit??previous.automaticFit??(previous.fittingResult?{execution:previous.fittingResult.execution,result:previous.fittingResult}:undefined);
  return {...next,fittingResult:null,...(record?{automaticFit:{...record,invalidation:{changedAt:new Date().toISOString(),reasons:[...new Set([...(record.invalidation?.reasons??[]),...reasons])]}}}:{})};
}
