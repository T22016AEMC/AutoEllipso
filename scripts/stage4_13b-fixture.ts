import {createSiO2OnSiProject} from '../src/data/defaultProjects';
import {genOscConstants,encodeGenOsc} from '../src/models/genOsc';
import type {GenOscState} from '../src/models/genOsc';
import {HC_EV_NM} from '../src/models/base';
import {calculatePoint} from '../src/solver/calculator';
import {withSubstrateOxide} from '../src/solver/substrateOxide';

/** Synthetic energy-relative fixtures only; no measured sample parameters. */
export function genOscFixture(kind='single',single=false,sigma=true,location=.72,width=.08) {
  const project=createSiO2OnSiProject(),lo=1.45,hi=6.15,span=hi-lo,film=project.layers[0];
  const state:GenOscState={b0:2.25,poleEnergyEv:2.4*hi,poleStrength:.03,oscillators:[]};
  if(kind!=='transparent')state.oscillators.push({kind:kind==='drude'?'drude':'gaussian',amplitude:kind==='drude'?.8:.9,energyEv:lo+location*span,widthEv:kind==='drude'?.2:width*span});
  if(kind==='mixed')state.oscillators.push({kind:'lorentz',amplitude:.45,energyEv:lo+.28*span,widthEv:.10*span});
  if(kind==='vuv')state.oscillators.push({kind:'gaussian',amplitude:1.5,energyEv:1.7*hi,widthEv:.25*span});
  film.modelId='genosc_reference';film.parameters=Object.fromEntries(Object.entries(encodeGenOsc(state)).map(([id,current])=>[id,{id,name:id,current,initial:current,min:current,max:current,fit:false,unit:''}]));
  film.thickness=80;film.thicknessInitial=80;film.thicknessMin=20;film.thicknessMax=180;film.thicknessFit=true;
  project.substrate=withSubstrateOxide(project.substrate,2);project.substrate.oxide!.fit=false;
  const wavelengths=Array.from({length:81},(_,i)=>HC_EV_NM/(lo+i*span/80)),angles=single?[70]:[65,70,75];
  let seed=413;const uniform=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return ((seed>>>0)+.5)/4294967296;};
  const points=angles.flatMap(aoi=>wavelengths.map((wavelength,i)=>{
    const c=calculatePoint(project.ambient,project.layers,project.substrate,wavelength,aoi),r=Math.sqrt(-2*Math.log(uniform())),t=2*Math.PI*uniform();
    return {id:`${aoi}-${i}`,wavelength,aoi,psiExp:c.psiDeg+.03*r*Math.cos(t),deltaExp:(c.deltaDeg+.03*r*Math.sin(t)+360)%360,...(sigma?{psiSigma:.03,deltaSigma:.03}:{})};
  }));
  const truth=wavelengths.map(wavelength=>({wavelength,...genOscConstants(wavelength,state)}));
  const spectrum=truth.map(q=>({wavelength:q.wavelength,n:q.n,k:q.k}));
  film.thickness=74;film.thicknessInitial=74;
  project.experimentData!.points=points;project.experimentData!.angles=angles;
  project.fittingConfig={...project.fittingConfig,fitWeighting:sigma?'standard_deviation':'uniform',activeFitAois:angles,fitWavelengthMin:Math.min(...wavelengths),fitWavelengthMax:Math.max(...wavelengths)};
  return {project,state,truth,spectrum,widthEv:width*span};
}
