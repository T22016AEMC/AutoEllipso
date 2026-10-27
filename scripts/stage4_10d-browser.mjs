import assert from 'node:assert/strict';
import fs from 'node:fs';
import {preview} from 'vite';
import {chromium} from 'playwright';
const dir='.qa/stage4_10d/browser';fs.mkdirSync(dir,{recursive:true});
const fixture=JSON.parse(fs.readFileSync('.qa/stage4_10b/legacy-project.json','utf8'));
const csv='Wavelength(nm),AOI(deg),Psi(deg),Delta(deg)\n'+fixture.experimentData.points.map(p=>[p.wavelength,p.aoi,p.psiExp,p.deltaExp].join(',')).join('\n');
const server=await preview({preview:{host:'127.0.0.1',port:0}}),url=`http://127.0.0.1:${server.httpServer.address().port}`;
const browser=await chromium.launch({headless:true,channel:'msedge'}),page=await browser.newPage({viewport:{width:1440,height:1000}}),checks=[],errors=[];
page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',d=>d.accept());
async function saved(){const[d]=await Promise.all([page.waitForEvent('download'),page.locator('#btn-save-project').click()]);return JSON.parse(fs.readFileSync(await d.path(),'utf8'));}
async function imported(){await page.locator('#btn-import-csv').click();await page.locator('input[type=file][accept=".csv,.txt,.dat"]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});await page.getByRole('button',{name:'確認並匯入光譜數據'}).click();}
async function check(name,fn){await fn();checks.push({name,passed:true});console.log('PASS '+name);}
async function fit(expected){await page.locator('#btn-auto-fit').click();await page.getByRole('button',{name:'關閉檢視',exact:true}).waitFor({timeout:360000});await page.getByRole('button',{name:'關閉檢視',exact:true}).click();const p=await saved();assert.equal(p.fittingResult.substrateOxide.enabled,expected);assert.ok(Number.isFinite(p.fittingResult.rawMse));const labels=await page.getByTestId('fit-substrate-oxide').allTextContents();assert.ok(labels.some(s=>s.includes(expected?'擬合包含 2 nm 基板氧化層':'擬合不含基板氧化層')));fs.writeFileSync(`${dir}/fit-${expected?'on':'off'}.json`,JSON.stringify(p));}
try{
 await page.goto(url);
 const card=page.locator('#substrate-card'),toggle=card.getByRole('checkbox',{name:'樣品結構：基板氧化層',exact:true}),thickness=card.getByRole('spinbutton',{name:'樣品結構：氧化層固定厚度（nm）'});
 let initial;
 await check('Initial built-in example exposes unchecked controls inside left Substrate card',async()=>{assert.ok(await toggle.isVisible());assert.equal(await toggle.isChecked(),false);assert.equal(await thickness.inputValue(),'2');initial=await saved();assert.equal(initial.substrate.oxide,undefined);});
 await check('Actual CSV replacement enables 2 nm, shows notice and preserves name/film configuration',async()=>{await imported();assert.equal(await toggle.isChecked(),true);assert.equal(await thickness.inputValue(),'2');assert.ok(await page.getByTestId('oxide-default-notice').isVisible());const p=await saved();assert.equal(p.name,initial.name);assert.deepEqual(p.layers,initial.layers);});
 await check('Automatic with default oxide on completes and labels result',()=>fit(true));
 await check('Manual off and manual thickness survive later CSV; userSet persists in JSON',async()=>{await toggle.uncheck();await imported();let p=await saved();assert.equal(p.substrate.oxide.enabled,false);assert.equal(p.substrate.oxide.userSet,true);await thickness.fill('2.3');await imported();p=await saved();assert.equal(p.substrate.oxide.thicknessNm,2.3);assert.equal(p.substrate.oxide.enabled,false);});
 await check('Automatic with oxide off completes and labels result',()=>fit(false));
 await check('Automatic jointly fits oxide; result, uncertainty, bounds and saved JSON retain fit settings',async()=>{
  await thickness.fill('1.5');await toggle.check();
  const fitToggle=card.getByRole('checkbox',{name:'樣品結構：擬合氧化層厚度',exact:true});await fitToggle.check();
  assert.equal(await card.getByRole('spinbutton',{name:'樣品結構：氧化層厚度下限（nm）'}).inputValue(),'1');
  assert.equal(await card.getByRole('spinbutton',{name:'樣品結構：氧化層厚度上限（nm）'}).inputValue(),'3');
  await page.locator('#btn-auto-fit').click();await page.getByRole('button',{name:'關閉檢視',exact:true}).waitFor({timeout:360000});await page.getByRole('button',{name:'關閉檢視',exact:true}).click();
  const p=await saved(),info=p.fittingResult.substrateOxide;
  fs.writeFileSync(dir+'/fit-oxide.json',JSON.stringify(p));
  assert.equal(info.fit,true);assert.ok(info.thicknessNm>=1&&info.thicknessNm<=3);
  const parameter=p.fittingResult.statistics.parameters.find(v=>v.id==='substrate.oxideThickness');assert.ok(parameter);
  if(parameter.boundaryHit){assert.equal(info.boundaryHit,true);assert.equal(info.stdError,null);assert.ok(info.warning.includes('碰到'));}
  else assert.ok(p.fittingResult.statistics.covariance.ids.includes('substrate.oxideThickness'));
  assert.ok((await page.getByTestId('oxide-fit-summary').allTextContents()).some(s=>s.includes('擬合值')&&s.includes('1–3 nm')));
  assert.equal(p.substrate.oxide.fit,true);assert.equal(p.substrate.oxide.minNm,1);assert.equal(p.substrate.oxide.maxNm,3);assert.equal(p.substrate.oxide.userSet,true);
  await page.locator('input[type=file][accept=".json"]').setInputFiles({name:'fitted-roundtrip.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});assert.deepEqual((await saved()).substrate.oxide,p.substrate.oxide);
  fs.writeFileSync(dir+'/fit-oxide.json',JSON.stringify(p));
 });
 await check('Save and reopen preserves settings; old JSON without oxide stays off and visible',async()=>{const p=await saved();await page.locator('input[type=file][accept=".json"]').setInputFiles({name:'roundtrip.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});assert.deepEqual((await saved()).substrate.oxide,p.substrate.oxide);await page.locator('input[type=file][accept=".json"]').setInputFiles({name:'old.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});assert.equal((await saved()).substrate.oxide,undefined);assert.ok(await toggle.isVisible());assert.equal(await toggle.isChecked(),false);});
 assert.deepEqual(errors,[]);await page.screenshot({path:dir+'/left-card.png',fullPage:true});fs.writeFileSync(dir+'/browser.json',JSON.stringify({checks,errors},null,2));
}finally{await browser.close();await server.close();}
