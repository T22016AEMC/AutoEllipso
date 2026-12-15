/**
 * Targeted tests for the 2026-12-14 small fixes (F1-F5). One section per fix.
 * Usage: tsx scripts/fix-20261214-tests.ts [F1|F2|F3|F4|F5]   (no argument = all sections present)
 */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {inspectCsv,convertRowsToPoints} from '../src/data/csvParser';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
import {calculatePoint} from '../src/solver/calculator';
import {solveEllipsometryTMM} from '../src/solver/transferMatrix';
import {Complex} from '../src/optics/complex';
import {evaluateSubstrateOpticalConstants} from '../src/solver/calculator';
import {measuredSubstrateCovers} from '../src/solver/measuredSubstrate';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {resolveObjectURL} from 'node:buffer';
import {exportOpticalConstantsCsv,exportFittedCurveCsv,opticalConstantsCsv,fittedCurveCsv} from '../src/data/export';
import {manualMse} from '../src/fitting/measurementObjective';
import {computeMultiAoiResidualMetrics} from '../src/fitting/residual';
import {describeSubstrateOxide,withSubstrateOxide} from '../src/solver/substrateOxide';
import {calculateSpectrum} from '../src/solver/calculator';
import {computeFitStatistics} from '../src/fitting/statistics';
import {countFittedParameters,objectiveMetrics,measurementResidual} from '../src/fitting/measurementObjective';
import type {FitObjective} from '../src/fitting/measurementObjective';

const only=process.argv[2];
const outDir='.qa/fix_20261214';mkdirSync(outDir,{recursive:true});
const results:{name:string;passed:boolean;detail?:string}[]=[];
async function test(section:string,name:string,fn:()=>unknown){
  if(only&&only!==section)return;
  try{await fn();results.push({name:`${section} ${name}`,passed:true});console.log('PASS',section,name);}
  catch(e){results.push({name:`${section} ${name}`,passed:false,detail:String(e)});console.log('FAIL',section,name,String(e));}
}
const skippedCount=(r:{skipped?:{count:number}[]})=>(r.skipped??[]).reduce((a,s)=>a+s.count,0);
const reasons=(r:{skipped?:{reason:string;count:number}[]})=>Object.fromEntries((r.skipped??[]).map(s=>[s.reason,s.count]));

// ---------------------------------------------------------------- F1
await test('F1','semicolon + decimal comma is read as decimals (not truncated)',()=>{
  const r=inspectCsv('Wavelength;AOI;Psi;Delta\n500,5;70,0;30,25;100,5\n600,5;70,0;31,75;110,25');
  assert.equal(r.suggestedMapping.delimiter,';');
  assert.deepEqual(r.points.map(p=>[p.wavelength,p.aoi,p.psiExp,p.deltaExp]),[[500.5,70,30.25,100.5],[600.5,70,31.75,110.25]]);
  assert.equal(skippedCount(r),0);
  const neg=convertRowsToPoints([['500,5','-0,5','30','10']],{...r.suggestedMapping,hasHeader:false,aoiCol:-1,psiCol:2,deltaCol:3,fixedAoi:65});
  assert.equal(neg.points[0].wavelength,500.5);
  // sigma columns follow the same rule
  const sg=inspectCsv('Wavelength\tPsi\tDelta\tsig_psi\n500\t30,5\t100\t0,03');
  assert.equal(sg.points[0].psiExp,30.5);assert.equal(sg.points[0].psiSigma,0.03);
});
await test('F1','tab delimiter also uses decimal comma; comma delimiter unchanged',()=>{
  const t=inspectCsv('Wavelength\tPsi\tDelta\n500,5\t30,25\t100,5');
  assert.deepEqual(t.points.map(p=>[p.wavelength,p.psiExp,p.deltaExp]),[[500.5,30.25,100.5]]);
  const c=inspectCsv('Wavelength,Psi,Delta\n500,30.25,100.5\n600,31,110');
  assert.equal(c.suggestedMapping.delimiter,',');
  assert.deepEqual(c.points.map(p=>[p.wavelength,p.psiExp,p.deltaExp]),[[500,30.25,100.5],[600,31,110]]);
  // quoted "30,25" in a comma file stays on the old behaviour (parseFloat -> 30)
  const q=inspectCsv('Wavelength,Psi,Delta\n500,"30,25",100');
  assert.equal(q.points[0].psiExp,30);
});
await test('F1','mapped AOI column with an invalid value skips the row (no fixedAoi substitution)',()=>{
  const r=inspectCsv('Wavelength,AOI,Psi,Delta\n500,70,30,100\n510,abc,30,100\n520,95,30,100\n530,0,30,100\n540,,30,100\n550,65,30,100');
  assert.equal(r.suggestedMapping.aoiCol,1);
  assert.deepEqual(r.points.map(p=>[p.wavelength,p.aoi]),[[550,65],[500,70]].sort((a,b)=>a[1]-b[1]));
  assert.equal(skippedCount(r),4);assert.equal(reasons(r).aoi_invalid,4);
  assert.deepEqual(r.skipped![0].firstRows,[3,4,5,6]);
  // AOI column not mapped: fixedAoi still used
  const fixed=convertRowsToPoints(r.rawRows,{...r.suggestedMapping,aoiCol:-1,fixedAoi:62});
  assert.equal(fixed.points.length,6);assert.ok(fixed.points.every(p=>p.aoi===62));assert.equal(skippedCount(fixed),0);
});
await test('F1','Psi outside [0,90] is skipped, not clamped',()=>{
  const r=inspectCsv('Wavelength,AOI,Psi,Delta\n500,70,-5,100\n510,70,95,100\n520,70,0,100\n530,70,90,100\n540,70,45,100');
  assert.deepEqual(r.points.map(p=>p.psiExp).sort((a,b)=>a-b),[0,45,90]);
  assert.equal(skippedCount(r),2);assert.equal(reasons(r).psi_out_of_range,2);assert.deepEqual(r.skipped![0].firstRows,[2,3]);
});
await test('F1','blank / non-numeric rows are counted with reason and first rows',()=>{
  const r=inspectCsv('Wavelength,AOI,Psi,Delta\n500,70,30,100\n,,,\n510,70,,100\n520,70,x,100\n530,70,30,Infinity\n-5,70,30,100\n540,70,31,101');
  assert.equal(r.points.length,2);assert.equal(skippedCount(r),5);
  assert.deepEqual(reasons(r),{blank_row:1,non_numeric:3,wavelength_nonpositive:1});
  const nn=r.skipped!.find(s=>s.reason==='non_numeric')!;assert.deepEqual(nn.firstRows,[4,5,6]);
  const many=inspectCsv('W,P,D\n'+Array.from({length:12},()=>'x,1,1').join('\n'));
  assert.equal(many.points.length,0);assert.equal(many.skipped![0].count,12);assert.equal(many.skipped![0].firstRows.length,5);
});
await test('F1','Wavenumber / cm-1 header is not auto-detected as µm; unit warning is raised',()=>{
  for(const h of ['Wavenumber(cm-1)','Wavenumber (cm^-1)','wave number [cm⁻¹]']){
    const r=inspectCsv(`${h},Psi,Delta\n10000,30,100`);
    assert.equal(r.suggestedMapping.wavelengthUnit,'nm',h);assert.ok(r.unitWarning,h);
  }
  const um=inspectCsv('Wavelength(µm),Psi,Delta\n0.5,30,100');assert.equal(um.suggestedMapping.wavelengthUnit,'um');assert.equal(um.unitWarning,undefined);
  const nm=inspectCsv('Wavelength(nm),Psi,Delta\n500,30,100');assert.equal(nm.unitWarning,undefined);
});
await test('F1','raw_psi_delta.csv imports identically to the pre-change result (2127 points, 0 skipped)',()=>{
  const file='.qa/real_sample/raw_psi_delta.csv',before=`${outDir}/f1-before.json`;
  if(!existsSync(file)||!existsSync(before))throw new Error('missing fixture or f1-before.json');
  const now=inspectCsv(readFileSync(file,'utf8')),old=JSON.parse(readFileSync(before,'utf8'));
  assert.equal(now.points.length,2127);assert.equal(skippedCount(now),0);
  assert.equal(old.n,2127);
  assert.deepEqual(JSON.parse(JSON.stringify(now.points)),old.points);
  const {delimiter,...mapping}=now.suggestedMapping;assert.equal(delimiter,',');assert.deepEqual(mapping,old.mapping);
});

await test('F1','existing CSV assertions (scientific-tests / worker-tests copies) still hold',()=>{
  const csv=inspectCsv('Wavelength(nm),AOI,Psi,Delta,sig_psi,sig_delta\n500,70,25,-30,0.03,0.04\n600,70,30,100,0.05,0.06\n700,70,35,180,0,NaN');
  const m=csv.suggestedMapping;
  assert.deepEqual([m.wavelengthCol,m.aoiCol,m.psiCol,m.deltaCol,m.sigmaPsiCol,m.sigmaDeltaCol],[0,1,2,3,4,5]);
  assert.equal(csv.points[0].psiExp,25);assert.equal(csv.points[0].deltaExp,330);assert.equal(csv.points[1].psiSigma,.05);
  assert.ok(!('psiSigma' in csv.points[2]));
  assert.equal(convertRowsToPoints(csv.rawRows,{...m,deltaConvention:'reversed'}).points[1].deltaExp,260);
  const h=inspectCsv('sig_psi,err_delta,Psi(deg),Delta(deg),AOI, Wavelength(µm),Psi,Delta,std_other\n.1,.2,30,100,65,.633,99,99,1').suggestedMapping;
  assert.deepEqual([h.psiCol,h.deltaCol,h.aoiCol,h.sigmaPsiCol,h.sigmaDeltaCol,h.wavelengthCol],[2,3,4,0,1,5]);assert.equal(h.wavelengthUnit,'um');
  const nh=inspectCsv('500,30,100\n600,32,120').suggestedMapping;
  assert.deepEqual([nh.wavelengthCol,nh.psiCol,nh.deltaCol,nh.aoiCol],[0,1,2,-1]);
  const w=inspectCsv('Wavelength,Psi,Delta\n450.123456789,30.123456789,155.123456789\n500,31,-10\n550,32,1e20\nInfinity,33,170\n600,Infinity,180');
  assert.equal(w.points.length,3);assert.equal(w.points[0].psiExp,30.123456789);assert.equal(w.points[1].deltaExp,350);
});

// ---------------------------------------------------------------- F2
await test('F2','non-finite optical constant / thickness throws with layer name, wavelength and AOI',()=>{
  const p=createMultiAoiSiO2OnSiProject();
  const poison=(key:string,value:number)=>{const layers=structuredClone(p.layers);layers[0].parameters[key].current=value;return layers;};
  const keys=Object.keys(p.layers[0].parameters);
  for(const key of keys){
    for(const bad of [NaN,Infinity]){
      assert.throws(()=>calculatePoint(p.ambient,poison(key,bad),p.substrate,633,65),(e:Error)=>{
        // some parameters (e.g. a Cauchy B/C that only enters via a product) still reach n/k as NaN; all must name layer + wavelength + AOI
        return e.message.includes(p.layers[0].name)&&e.message.includes('633')&&e.message.includes('65');
      },`${key}=${bad}`);
    }
  }
  const thick=structuredClone(p.layers);thick[0].thickness=NaN;
  assert.throws(()=>calculatePoint(p.ambient,thick,p.substrate,633,65),(e:Error)=>e.message.includes(p.layers[0].name)&&e.message.includes('633')&&e.message.includes('65'));
  thick[0].thickness=Infinity;
  assert.throws(()=>calculatePoint(p.ambient,thick,p.substrate,500,70),/厚度/);
});
await test('F2','TMM entry rejects a non-finite thickness (names layer, wavelength, AOI)',()=>{
  assert.throws(()=>solveEllipsometryTMM(Complex.ONE,[{thicknessNm:NaN,N:new Complex(1.5,0),name:'測試層'}],new Complex(3.9,0.02),550,60),(e:Error)=>e.message.includes('測試層')&&e.message.includes('550')&&e.message.includes('60'));
});
await test('F2','non-finite substrate and ambient constants throw',()=>{
  const p=createMultiAoiSiO2OnSiProject();
  assert.throws(()=>calculatePoint({...p.ambient,n:NaN},p.layers,p.substrate,633,65),/環境/);
});
await test('F2','finite input is bit-identical to the pre-change forward calculation (2127 points)',()=>{
  const before=JSON.parse(readFileSync(`${outDir}/f2-before.json`,'utf8')) as number[][];
  const pts=inspectCsv(readFileSync('.qa/real_sample/raw_psi_delta.csv','utf8')).points,p=createMultiAoiSiO2OnSiProject();
  assert.equal(before.length,2127);assert.equal(pts.length,2127);
  pts.forEach((q,i)=>{const r=calculatePoint(p.ambient,p.layers,p.substrate,q.wavelength,q.aoi);
    for(const [a,b] of [[r.psiDeg,before[i][0]],[r.deltaDeg,before[i][1]],[r.rho.re,before[i][2]],[r.rho.im,before[i][3]]])assert.ok(Object.is(a,b),`point ${i}: ${a} vs ${b}`);});
});

// ---------------------------------------------------------------- F3
{
  const base=createMultiAoiSiO2OnSiProject();
  const ws=[...Array.from({length:Math.floor((1684-290)/10)+1},(_,i)=>290+10*i),1684.55];
  const measured={kind:'nk' as const,source:'F3 test table (Si-final sampled)',ambient:{...base.ambient},
    tables:[{points:ws.map(wavelength=>{const N=evaluateSubstrateOpticalConstants(base.substrate,wavelength);return {wavelength,n:N.re,k:N.im};})}]};
  const substrate={...base.substrate,measured};
  const dataMin=Math.min(...base.experimentData!.points.map(p=>p.wavelength));
  /** Runs the workflow only through the data stage: stops as soon as the first progress report after the preflight arrives. */
  const dataStage=async(min:number,max:number)=>{
    let stop=false,passed=false;
    try{
      await runAutomatedEllipsometryFit({ambient:base.ambient,layers:base.layers,substrate,points:base.experimentData!.points,
        config:{...base.fittingConfig,fitWavelengthMin:min,fitWavelengthMax:max},targetModelId:'gaussian',selectedAois:[65,70,75],
        shouldStop:()=>stop,onProgress:r=>{if(r.stage==='validating_data'){passed=true;stop=true;}}});
    }catch(e){return {passed,error:String(e)};}
    return {passed,error:''};
  };
  await test('F3','covers() mirrors the table range (290-1684.55 nm)',()=>{
    assert.equal(dataMin,190);
    assert.equal(measuredSubstrateCovers(measured,190),false);assert.equal(measuredSubstrateCovers(measured,289.99),false);
    assert.equal(measuredSubstrateCovers(measured,290),true);assert.equal(measuredSubstrateCovers(measured,1684.55),true);assert.equal(measuredSubstrateCovers(measured,1684.56),false);
    assert.equal(measuredSubstrateCovers(measured,NaN),false);
  });
  await test('F3','data contains 190 nm, fit range 300-900: data stage passes (no substrate range error)',async()=>{
    const r=await dataStage(300,900);
    assert.equal(r.passed,true,r.error);assert.match(r.error,/中止/);assert.doesNotMatch(r.error,/超出表格有效範圍/);
  });
  await test('F3','fit range including 190 nm still errors, and the message says the fit range can be narrowed',async()=>{
    const r=await dataStage(190,900);
    assert.equal(r.passed,false);assert.match(r.error,/超出表格有效範圍/);assert.match(r.error,/可縮小擬合範圍/);
  });
  await test('F3','full fit with fit range 300-900 completes; points outside the table keep no calculated values',async()=>{
    const out=await runAutomatedEllipsometryFit({ambient:base.ambient,layers:base.layers,substrate,points:base.experimentData!.points,
      config:{...base.fittingConfig,fitWavelengthMin:300,fitWavelengthMax:900},targetModelId:'gaussian',selectedAois:[65,70,75]});
    const uncalc=out.updatedPoints.filter(p=>p.psiCalc===undefined);
    assert.equal(out.updatedPoints.length,base.experimentData!.points.length);
    assert.ok(uncalc.length>0&&uncalc.every(p=>p.wavelength<290));
    assert.ok(out.updatedPoints.filter(p=>p.wavelength>=290).every(p=>Number.isFinite(p.psiCalc)&&Number.isFinite(p.deltaCalc)));
  });
}

// ---------------------------------------------------------------- F4
{
  /** Runs fn with a stubbed document and returns the text of every downloaded file (name -> content). */
  const captureDownloads=async(fn:()=>void)=>{
    const saved=Object.getOwnPropertyDescriptor(globalThis,'document'),pending:{name:string;href:string}[]=[];
    Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>{const a={download:'',href:'',click:()=>pending.push({name:a.download,href:a.href})};return a;},body:{appendChild(){},removeChild(){}}}});
    try{fn();}finally{if(saved)Object.defineProperty(globalThis,'document',saved);else delete (globalThis as any).document;}
    const out:Record<string,string>={},bytes:Record<string,number[]>={};
    for(const d of pending){const blob=resolveObjectURL(d.href);assert.ok(blob,'download blob not found');const buf=new Uint8Array(await blob!.arrayBuffer());bytes[d.name]=[...buf.slice(0,4)];out[d.name]=new TextDecoder('utf-8',{ignoreBOM:true}).decode(buf);}
    return {out,bytes};
  };
  const csvFields=(line:string)=>{const f:string[]=[];let cur='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(q&&line[i+1]==='"'){cur+='"';i++;}else q=!q;}else if(c===','&&!q){f.push(cur);cur='';}else cur+=c;}f.push(cur);return f;};
  const count=(text:string,needle:string)=>text.split(needle).length-1;
  const reason='長文字原因：透明捷徑診斷 XYZ-REASON-UNIQUE，含逗號, 與引號"';
  const project=()=>{
    const p=createMultiAoiSiO2OnSiProject();
    p.fittingResult={numParameters:4,transparent_shortcut_used:false,transparent_shortcut_reason:reason,parameters:[]} as any;
    return p;
  };

  await test('F4','CSV downloads start with a UTF-8 BOM (optical constants and fitted curve)',async()=>{
    const p=project(),curve=[{wavelength:300,n:1.5,k:0},{wavelength:400,n:1.49,k:0},{wavelength:500,n:1.48,k:0}];
    const {out:files,bytes}=await captureDownloads(()=>{exportOpticalConstantsCsv(curve,'AutoEllipso_optical_constants.csv','physical');exportFittedCurveCsv(p);});
    for(const name of ['AutoEllipso_optical_constants.csv','AutoEllipso_fitted_curve.csv']){
      assert.ok(files[name]!==undefined,name);assert.deepEqual(bytes[name].slice(0,3),[0xEF,0xBB,0xBF],name);assert.equal(files[name].charCodeAt(0),0xFEFF,name);assert.equal(files[name].charCodeAt(1)===0xFEFF,false);
    }
    assert.ok(files['AutoEllipso_optical_constants.csv'].startsWith('\uFEFFWavelength,n,k'));
    // the CSV builders themselves (used by existing tests) stay BOM-free
    assert.ok(opticalConstantsCsv(curve).startsWith('Wavelength,'));
  });
  await test('F4','long text appears only on the first row; column count and order are unchanged',()=>{
    const p=project(),{csv}=fittedCurveCsv(p),lines=csv.split('\n');
    assert.equal(count(csv,'XYZ-REASON-UNIQUE'),1);
    const header=csvFields(lines[0]),idx=header.indexOf('transparent_shortcut_reason');assert.ok(idx>0);
    for(const [i,l] of lines.slice(1).entries()){const f=csvFields(l);assert.equal(f.length,header.length,`row ${i}`);assert.equal(f[idx],i===0?reason:'',`row ${i}`);}
    // optical constants: oxide reference/source/license + shortcut reason
    const info=describeSubstrateOxide(withSubstrateOxide(p.substrate)),curve=[300,400,500,600].map(wavelength=>({wavelength,n:1.5,k:0}));
    const oc=opticalConstantsCsv(curve,'physical',info,{transparent_shortcut_used:false,transparent_shortcut_reason:reason} as any),ol=oc.split('\n'),oh=csvFields(ol[0]);
    assert.equal(count(oc,'XYZ-REASON-UNIQUE'),1);assert.ok(info.reference.length>10);assert.equal(count(oc,info.reference),1);assert.equal(count(oc,info.source),1);assert.equal(count(oc,info.license),1);
    for(const key of ['substrate_oxide_reference','substrate_oxide_source','substrate_oxide_license','transparent_shortcut_reason']){
      const k=oh.indexOf(key);assert.ok(k>0,key);ol.slice(1).forEach((l,i)=>{const f=csvFields(l);assert.equal(f.length,oh.length);assert.equal(f[k]===''||f[k]==='""',i>0,`${key} row ${i}`);});
    }
    // short columns are still filled on every row
    const en=oh.indexOf('substrate_oxide_enabled');ol.slice(1).forEach(l=>assert.equal(csvFields(l)[en],String(info.enabled)));
  });
  await test('F4','NCS project: statistics columns equal the manual MSE; psiDelta project unchanged',()=>{
    const p=project();assert.notEqual(p.fittingConfig.fitObjective,'psiDelta');
    const pts=p.experimentData!.points,aois=p.fittingConfig.activeFitAois;
    assert.ok(pts.every(q=>q.psiCalc!==undefined));
    const selected=pts.filter(q=>!aois||aois.length===0||aois.includes(q.aoi)),q=manualMse(selected,4);
    const {csv}=fittedCurveCsv(p),lines=csv.split('\n'),h=csvFields(lines[0]),row=csvFields(lines[1]);
    assert.equal(h[8],'MSE Manual (x1000; NCS)');assert.equal(h[11],'DOF (3n-m)');
    assert.equal(Number(row[8]),q.mse);assert.equal(Number(row[10]),q.rss);assert.equal(Number(row[11]),q.dof);assert.equal(q.dof,3*selected.length-4);
    assert.equal(Number(row[9]),q.rss/q.dof);
    assert.ok(Number(row[8])!==computeMultiAoiResidualMetrics(pts,aois,'uniform',1,1,4).mseWoollam);
    // psiDelta: identical to the legacy statistics
    const d=project();d.fittingConfig={...d.fittingConfig,fitObjective:'psiDelta'};
    const legacy=computeMultiAoiResidualMetrics(pts,d.fittingConfig.activeFitAois,d.fittingConfig.fitWeighting,d.fittingConfig.psiWeight,d.fittingConfig.deltaWeight,4);
    const dl=fittedCurveCsv(d).csv.split('\n'),dh=csvFields(dl[0]),dr=csvFields(dl[1]);
    assert.equal(dh.slice(8,14).join(','),'MSE Woollam,Reduced Chi Square,Chi Square,DOF,Weighting Mode,AOI MSE Woollam');
    assert.equal(dr.slice(8,13).join(','),[legacy.mseWoollam,legacy.reducedChiSquare,legacy.chiSquare,legacy.dof,legacy.weightingMode].join(','));
    // fit wavelength range is honoured for NCS (same points as the fit)
    const r=project();r.fittingConfig={...r.fittingConfig,fitWavelengthMin:300,fitWavelengthMax:600};
    const inRange=selected.filter(x=>x.wavelength>=300&&x.wavelength<=600),qr=manualMse(inRange,4);
    assert.equal(Number(csvFields(fittedCurveCsv(r).csv.split('\n')[1])[8]),qr.mse);assert.ok(qr.n<q.n);
  });
}

// ---------------------------------------------------------------- F5
{
  const run=(objective:FitObjective,thicknessValue:number)=>{
    const p=createMultiAoiSiO2OnSiProject(),layer=p.layers[0],points=p.experimentData!.points;
    const variables=[{id:'thickness',name:'d',value:thicknessValue,min:40,max:200},{id:'A',name:'A',value:1.46,min:1.3,max:1.7}];
    const evaluate=(v:number[])=>{const l=structuredClone(p.layers);l[0].thickness=v[0];l[0].parameters.A.current=v[1];return calculateSpectrum(p.ambient,l,p.substrate,points);};
    const residual=(v:number[])=>evaluate(v).flatMap(q=>measurementResidual(q.psiCalc!,q.deltaCalc!,q,objective));
    const values=variables.map(v=>v.value),stats=computeFitStatistics(variables,values,residual,{...(objective==='ncs'?{isAngularResidual:()=>false}:{})});
    const m=countFittedParameters(variables),metrics=objectiveMetrics(evaluate(values),'uniform',1,1,m,objective);
    return {stats,metrics,m,n:points.length,layer};
  };
  for(const objective of ['ncs','psiDelta'] as const){
    await test('F5',`${objective}: one parameter on its bound -> metrics and statistics report the same DOF`,()=>{
      const atBound=run(objective,40);                      // thickness sits on its lower bound (counted in m, excluded from covariance)
      const k=objective==='ncs'?3:2;
      assert.equal(atBound.m,2);assert.equal(atBound.stats.dof,k*atBound.n-2);assert.equal(atBound.metrics.dof,k*atBound.n-2);
      assert.equal(atBound.stats.dof,atBound.metrics.dof);
      assert.equal(atBound.stats.parameters.find(q=>q.id==='thickness')!.boundaryHit,true);
      // covariance / CI machinery keeps its internal DOF (boundary parameter excluded)
      assert.equal(atBound.stats.scaleDof,k*atBound.n-1);assert.equal(atBound.stats.covariance.ids.length,1);
      assert.equal(atBound.stats.reducedChiSquare,atBound.stats.chiSquare/(k*atBound.n-1));
      // no parameter on a bound: internal and reported DOF coincide, as before
      const inside=run(objective,100);
      assert.equal(inside.stats.dof,k*inside.n-2);assert.equal(inside.stats.scaleDof,inside.stats.dof);assert.equal(inside.stats.dof,inside.metrics.dof);
    });
  }
  await test('F5','countFittedParameters: fit flag, max>min, bound-hitters counted',()=>{
    assert.equal(countFittedParameters([{min:0,max:1},{min:2,max:2},{min:0,max:5,fitted:false},{min:0,max:5,locked:true},{min:0,max:5,fitted:true}]),2);
  });
}

// ---------------------------------------------------------------- end
writeFileSync(`${outDir}/fix-tests${only?'-'+only:''}.json`,JSON.stringify(results,null,2));
console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.passed).length,failed:results.filter(r=>!r.passed).map(r=>r.name)}));
if(results.some(r=>!r.passed))process.exitCode=1;
