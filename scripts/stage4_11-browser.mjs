import assert from 'node:assert/strict';
import fs from 'node:fs';
import {preview} from 'vite';
import {chromium} from 'playwright';
const dir='.qa/stage4_11',p=JSON.parse(fs.readFileSync(dir+'/uv-input.json','utf8')),out=JSON.parse(fs.readFileSync(dir+'/uv-after.json','utf8'));
p.layers=out.updatedLayers;p.substrate=out.updatedSubstrate;p.experimentData.points=out.updatedPoints;p.fittingResult=out.fittingResult;
const server=await preview({preview:{host:'127.0.0.1',port:0}}),browser=await chromium.launch({headless:true,channel:'msedge'});
const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],checks=[],dialogs=[];
page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
try {
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`);
 await page.locator('input[type=file][accept=".json"]').setInputFiles({name:'synthetic-uv.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))});
 await page.locator('#btn-auto-fit').click();await page.getByRole('button',{name:'關閉檢視',exact:true}).waitFor({timeout:360000});
 const label=page.getByTestId('transparent-residual-diagnostic').first();await label.scrollIntoViewIfNeeded();assert.ok(await label.isVisible());assert.ok((await label.textContent()).includes('透明假設不成立'));checks.push('Visible diagnostic states rejected hypothesis and full search');
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'下載物理模型 n/k CSV',exact:true}).first().click()]);
 const csv=fs.readFileSync(await download.path(),'utf8');assert.ok(csv.split('\n')[0].endsWith('transparent_shortcut_used,transparent_shortcut_reason'));assert.ok(csv.includes('"false","未使用透明捷徑'));checks.push('Actual n/k download appends disclosure fields');
 await page.getByRole('button',{name:'關閉檢視',exact:true}).click();
 const [saved]=await Promise.all([page.waitForEvent('download'),page.locator('#btn-save-project').click()]);const json=JSON.parse(fs.readFileSync(await saved.path(),'utf8'));
 assert.equal(json.fittingResult.transparent_shortcut_used,false);assert.equal(json.fittingResult.transparentResidualDiagnostic.status,'rejected');checks.push('Project JSON retains full diagnostic');
 assert.deepEqual(errors,[]);await page.screenshot({path:dir+'/diagnostic.png',fullPage:true});fs.writeFileSync(dir+'/browser.json',JSON.stringify({checks,errors},null,2));console.log(JSON.stringify({passed:checks.length,checks,errors}));
}finally{await browser.close();await server.close();}
