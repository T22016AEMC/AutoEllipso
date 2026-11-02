/** User-requested data preparation only: no fits, scoring, or acceptance thresholds. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createBlankProject} from '../src/data/defaultProjects';
import {modelRegistry} from '../src/modelRegistry/registry';
import {calculateSpectrum} from '../src/solver/calculator';
import {HC_EV_NM} from '../src/models/base';

const destination=process.argv[2]??'scripts/fixtures/organic-synthetic';
// Predeclared synthetic parameters; they are not inferred from experimental data.
const cases=[
 {id:'O01',kind:'UV narrow, low',d:60,oxide:1,A:.3,E0:4.82,sigma:.12},
 {id:'O02',kind:'UV narrow, medium',d:60,oxide:1,A:1.2,E0:4.82,sigma:.18},
 {id:'O03',kind:'UV narrow, high',d:60,oxide:2,A:2.4,E0:4.82,sigma:.25},
 {id:'O04',kind:'UV broad',d:60,oxide:1.5,A:1.2,E0:4.82,sigma:.6},
 {id:'O05',kind:'UV, thinner film',d:40,oxide:1,A:1.5,E0:4.82,sigma:.22},
 {id:'O06',kind:'UV, thicker film',d:85,oxide:2,A:1.5,E0:4.82,sigma:.22},
 {id:'O07',kind:'visible single peak',d:60,oxide:1,A:.8,E0:2.5,sigma:.2},
 {id:'O08',kind:'visible broad single peak',d:72,oxide:1.5,A:1.4,E0:2.1,sigma:.45},
 {id:'O09',kind:'fully transparent',d:60,oxide:1,A:0,E0:4.8,sigma:.3},
 {id:'O10',kind:'weak absorption tail',d:60,oxide:2,A:.08,E0:7,sigma:1.1},
 {id:'O11',kind:'two UV peaks',d:60,oxide:1,A:1,E0:4.82,sigma:.17,A2:.6,E02:5.7,sigma2:.24},
 {id:'O12',kind:'UV and visible peaks',d:48,oxide:1.5,A:1.2,E0:4.82,sigma:.23,A2:.5,E02:2.8,sigma2:.3},
];
const wavelengths=Array.from({length:241},(_,i)=>HC_EV_NM/(HC_EV_NM/1700+(HC_EV_NM/190-HC_EV_NM/1700)*i/240));
const angles=[65,70,75],metadata:any[]=[];
fs.mkdirSync(destination,{recursive:true});
for(const [i,c] of cases.entries()){
 const p=createBlankProject(),film=p.layers[0];
 film.modelId='gaussian';film.thickness=c.d;film.thicknessInitial=c.d;
 const params={eps_inf:2.25,A:c.A,E0:c.E0,sigma:c.sigma,A2:c.A2??0,E02:c.E02??6,sigma2:c.sigma2??.3};
 film.parameters=modelRegistry.createParameterSet('gaussian');
 for(const [key,value]of Object.entries(params))film.parameters[key]={...film.parameters[key],current:value,initial:value};
 p.substrate.oxide={enabled:true,material:'native_jellison',thicknessNm:c.oxide,fit:false,minNm:0,maxNm:10};
 const clean=calculateSpectrum(p.ambient,[film],p.substrate,angles.flatMap(aoi=>wavelengths.map((wavelength,j)=>({id:`${c.id}-${aoi}-${j}`,wavelength,aoi,psiExp:0,deltaExp:0}))));
 const initialSeed=2026110200+i;let seed=initialSeed;
 const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
 const noise=clean.map(q=>{const r=Math.sqrt(-2*Math.log(Math.max(1e-12,random()))),phi=2*Math.PI*random();return{...q,psiCalc:q.psiCalc!+.03*r*Math.cos(phi),deltaCalc:q.deltaCalc!+.03*r*Math.sin(phi)};});
 const files={clean:c.id+'-clean.csv',noisy:c.id+'-noisy.csv',truth:c.id+'-truth.csv'};
 const csv=(rows:typeof clean)=>'wavelength_nm,AOI_deg,Psi_deg,Delta_deg\n'+rows.map(q=>[q.wavelength,q.aoi,q.psiCalc,q.deltaCalc].join(',')).join('\n')+'\n';
 fs.writeFileSync(path.join(destination,files.clean),csv(clean));fs.writeFileSync(path.join(destination,files.noisy),csv(noise));
 const grid=[...new Set([...wavelengths,...Array.from({length:1001},(_,j)=>HC_EV_NM/(HC_EV_NM/1700+(HC_EV_NM/190-HC_EV_NM/1700)*j/1000))])].sort((a,b)=>a-b);
 const truth=grid.map(w=>({w,...modelRegistry.get('gaussian')!.calculate(w,params)}));
 fs.writeFileSync(path.join(destination,files.truth),'wavelength_nm,n,k\n'+truth.map(q=>[q.w,q.n,q.k].join(',')).join('\n')+'\n');
 assert.equal(clean.length,241*3);assert.ok([...clean,...noise].every(q=>Number.isFinite(q.psiCalc)&&Number.isFinite(q.deltaCalc)));assert.ok(truth.every(q=>Number.isFinite(q.n)&&Number.isFinite(q.k)));
 metadata.push({id:c.id,description:c.kind,files,truthModel:'gaussian',truthParameters:params,thicknessNm:c.d,ambient:p.ambient,substrate:p.substrate,aoi:angles,wavelengthRangeNm:[Math.min(...wavelengths),Math.max(...wavelengths)],wavelengthGrid:'241 uniform photon-energy samples',pointsPerVersion:clean.length,noise:{clean:{sigmaDeg:0},noisy:{distribution:'independent Gaussian Psi/Delta',sigmaDeg:.03,seed:initialSeed,rng:'LCG 1664525/1013904223 modulo 2^32; Box-Muller; no clipping or Delta wrapping'}},actualSampledPeak:truth.reduce((a,b)=>b.k>a.k?b:a)});
}
fs.writeFileSync(path.join(destination,'description.json'),JSON.stringify({schemaVersion:1,purpose:'Synthetic preparation only; no fitting or pass/fail thresholds',decision:'User requested this set; numerical selections are synthetic design choices, not manual prescriptions',generation:'Same registered KK-consistent Gaussian dielectric model and calculateSpectrum TMM as G01/U03; two-peak cases use Gaussian A2/E02/sigma2; zero oscillator amplitude is transparent. All optical constants and Psi/Delta are generated, no measured input is read.',reproduce:'node --import tsx scripts/prepare-organic-synthetic.ts',cases:metadata},null,2)+'\n');
console.log(`Prepared ${metadata.length} cases, 24 measurement CSVs and 12 truth curves in ${destination}; no fits run.`);
