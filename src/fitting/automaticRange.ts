import type {AutomaticStartingRange,EllipsometryDataPoint,FittingConfig} from '../types/ellipsometry';
import {SPLINE_STAGES} from './splineRefinement';

/** Admit both Cauchy and the existing first M1 window (1 + 2 × control count parameters). */
export function automaticStartingRange(config:FittingConfig,points:EllipsometryDataPoint[],lo:number,hi:number):AutomaticStartingRange {
  const min=config.startingWavelengthMin,max=config.startingWavelengthMax;
  if(min===undefined&&max===undefined)return {source:'automatic'};
  const requested:[number|undefined,number|undefined]=[min,max];
  const minimumPoints=Math.max(6,1+2*SPLINE_STAGES[0]);
  const warning=!Number.isFinite(min)||!Number.isFinite(max)||!(min!<max!)?'起始範圍須同時填入有效的最小與最大波長':
    min!<lo||max!>hi?'起始範圍須落在完整擬合範圍內':points.filter(p=>p.wavelength>=min!&&p.wavelength<=max!).length<minimumPoints?`起始範圍至少需要${minimumPoints}個量測點（既有第一窗節點自由度門檻）`:undefined;
  return warning?{source:'fallback',requested,warning:warning+'；已退回自動規則'}:{source:'configured',requested,effective:[min!,max!]};
}
