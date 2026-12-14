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

// ---------------------------------------------------------------- end
writeFileSync(`${outDir}/fix-tests${only?'-'+only:''}.json`,JSON.stringify(results,null,2));
console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.passed).length,failed:results.filter(r=>!r.passed).map(r=>r.name)}));
if(results.some(r=>!r.passed))process.exitCode=1;
