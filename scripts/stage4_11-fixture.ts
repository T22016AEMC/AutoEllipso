import {createSiO2OnSiProject} from '../src/data/defaultProjects';
import {modelRegistry} from '../src/modelRegistry/registry';
import {calculatePoint} from '../src/solver/calculator';

/** Resonance position/width are fractions of the measured energy span, not a sample wavelength. */
export function stage411Fixture(shifted=false,absorbing=true,sigma=true) {
 const lo=shifted?1.35:1.5,hi=shifted?5.6:6.2,p=createSiO2OnSiProject(),l=p.layers[0];
 l.modelId=absorbing?'gaussian':'cauchy';l.parameters=modelRegistry.createParameterSet(l.modelId);
 const truth:Record<string,number>=absorbing?{eps_inf:2.25,A:1.25,E0:lo+.78*(hi-lo),sigma:.08*(hi-lo),A2:0,A3:0}:{A:1.5,B:.004,C:0,k0:0};
 for(const [key,value] of Object.entries(truth))l.parameters[key].current=value!;
 l.thickness=100;l.thicknessMin=60;l.thicknessMax=140;delete p.substrate.oxide;
 let seed=411;const uniform=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return ((seed>>>0)+.5)/4294967296;};
 const wavelengths=Array.from({length:61},(_,i)=>1239.841984/(lo+(hi-lo)*i/60));
 const points=[65,70,75].flatMap(aoi=>wavelengths.map((wavelength,i)=>{
  const c=calculatePoint(p.ambient,p.layers,p.substrate,wavelength,aoi),r=Math.sqrt(-2*Math.log(uniform())),t=2*Math.PI*uniform();
  return {id:`${aoi}-${i}`,wavelength,aoi,psiExp:c.psiDeg+.03*r*Math.cos(t),deltaExp:(c.deltaDeg+.03*r*Math.sin(t)+360)%360,
   ...(sigma?{psiSigma:.03,deltaSigma:.03}:{})};
 }));
 l.thickness=90;p.experimentData!.points=points;
 p.fittingConfig={...p.fittingConfig,fitWavelengthMin:Math.min(...wavelengths),fitWavelengthMax:Math.max(...wavelengths),activeFitAois:[65,70,75],
  maxBsplineKnots:40,oscillatorComplexity:'auto',fitWeighting:sigma?'standard_deviation':'uniform'};
 return {project:p,points,truth,wavelengths};
}
