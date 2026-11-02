import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createUserProject,projectWithImportedCsv} from '../src/data/userProjects';
import {createSiO2OnSiProject,createMultiAoiSiO2OnSiProject,createTiO2OnSiProject} from '../src/data/defaultProjects';
import {importProjectJson} from '../src/data/export';

const results:{name:string;passed:boolean;error?:string}[]=[];
function test(name:string,run:()=>void){try{run();results.push({name,passed:true});console.log('PASS',name);}catch(e){results.push({name,passed:false,error:String(e)});console.error('FAIL',name,e);}}
const sample=createSiO2OnSiProject(),dataset={...sample.experimentData!,filename:'measurement.series.CSV'};
test('All untouched template names follow the imported CSV filename without its final extension',()=>{
  for(const p of [createUserProject(),sample,createMultiAoiSiO2OnSiProject(),createTiO2OnSiProject()])assert.equal(projectWithImportedCsv(p,dataset).name,'measurement.series');
});
test('Automatically named projects follow a replacement CSV, including path basenames',()=>{
  const first=projectWithImportedCsv(createUserProject(),dataset);
  assert.equal(projectWithImportedCsv(first,{...dataset,filename:'C:\\measurements\\replacement.csv'}).name,'replacement');
});
test('A separately named project is retained even when it still has a template project ID',()=>{
  const p={...sample,name:'使用者命名的專案'};
  assert.equal(projectWithImportedCsv(p,dataset).name,p.name);
  const imported=projectWithImportedCsv(sample,dataset);imported.name='保留名稱';
  assert.equal(projectWithImportedCsv(imported,{...dataset,filename:'next.csv'}).name,'保留名稱');
});
test('Empty names use the CSV stem; an empty stem does not erase the existing name',()=>{
  assert.equal(projectWithImportedCsv({...sample,name:''},dataset).name,'measurement.series');
  assert.equal(projectWithImportedCsv(sample,{...dataset,filename:'.csv'}).name,sample.name);
});
test('CSV import keeps existing non-name meanings and does not add persistence fields',()=>{
  const p={...sample,name:'自訂專案'},next=projectWithImportedCsv(p,dataset,false);
  assert.deepEqual(Object.keys(next).sort(),Object.keys(p).sort());
  assert.equal(next.id,p.id);assert.equal(next.layers,p.layers);assert.equal(next.substrate,p.substrate);assert.equal(next.ambient,p.ambient);
  assert.equal(next.experimentData,dataset);assert.equal(next.fittingResult,null);
  assert.deepEqual(next.fittingConfig,{...p.fittingConfig,fitWavelengthMin:dataset.wavelengthMin,fitWavelengthMax:dataset.wavelengthMax,activeFitAois:dataset.angles});
});
test('Opening an existing JSON preserves its project name, configuration, layers and substrate',()=>{
  const p={...sample,name:'已儲存的專案'},loaded=importProjectJson(JSON.stringify(p));
  assert.equal(loaded.name,p.name);assert.deepEqual(loaded.fittingConfig,p.fittingConfig);assert.deepEqual(loaded.layers,p.layers);assert.deepEqual(loaded.substrate,p.substrate);
});
fs.mkdirSync('.qa/layout_cleanup',{recursive:true});fs.writeFileSync('.qa/layout_cleanup/unit-tests.json',JSON.stringify(results,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
