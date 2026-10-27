import assert from 'node:assert/strict';
import fs from 'node:fs';
import {preview} from 'vite';
import {chromium} from 'playwright';
const dir='.qa/stage4_10b';fs.mkdirSync(dir,{recursive:true});
const server=await preview({preview:{host:'127.0.0.1',port:0}}),url=`http://127.0.0.1:${server.httpServer.address().port}`;
const browser=await chromium.launch({headless:true,channel:'msedge'}),page=await browser.newPage({viewport:{width:1440,height:1000}}),checks=[],errors=[];
page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',d=>d.accept());
async function saved(){const [d]=await Promise.all([page.waitForEvent('download'),page.locator('#btn-save-project').click()]);return JSON.parse(fs.readFileSync(await d.path(),'utf8'));}
async function csv(){await page.locator('#btn-import-csv').click();await page.getByRole('button',{name:/單角度 \(70°\) 範例/}).click();await page.getByRole('button',{name:'確認並匯入光譜數據'}).click();}
async function check(name,fn){await fn();checks.push({name,passed:true});console.log('PASS '+name);}
try{
 await page.goto(url);
 await check('Initial standard demo is unchanged; CSV new project opts into 2 nm',async()=>{assert.equal((await saved()).substrate.oxide,undefined);await csv();assert.deepEqual((await saved()).substrate.oxide,{enabled:true,thicknessNm:2,material:'sio2_franta_fused'});});
 await page.locator('#substrate-card').click();
 const toggle=page.getByRole('checkbox',{name:'基板氧化層',exact:true}),thickness=page.getByRole('spinbutton',{name:'氧化層固定厚度（nm）'});
 await check('Visible card exposes enabled 2 nm and Franta source',async()=>{assert.equal(await toggle.isChecked(),true);assert.equal(await thickness.inputValue(),'2');assert.ok((await page.getByTestId('substrate-oxide-settings').innerText()).includes('Franta et al.'));});
 await check('Thickness and switch update saved project and retain explicit CSV choices',async()=>{await thickness.fill('3.2');await toggle.uncheck();let p=await saved();assert.equal(p.substrate.oxide.thicknessNm,3.2);assert.equal(p.substrate.oxide.enabled,false);await csv();p=await saved();assert.equal(p.substrate.oxide.thicknessNm,3.2);assert.equal(p.substrate.oxide.enabled,false);});
 await check('Old JSON and CSV replacement keep oxide absent',async()=>{await page.locator('input[type="file"][accept=".json"]').setInputFiles(dir+'/legacy-project.json');await page.locator('#substrate-card').click();assert.equal(await toggle.isChecked(),false);assert.equal((await saved()).substrate.oxide,undefined);await csv();assert.equal((await saved()).substrate.oxide,undefined);});
 await check('New-project menu enables 2 nm without changing standard factories',async()=>{await page.locator('#btn-new-project').click();await page.getByRole('button',{name:/空白自訂專案/}).click();assert.deepEqual((await saved()).substrate.oxide,{enabled:true,thicknessNm:2,material:'sio2_franta_fused'});await page.locator('#substrate-card').click();assert.equal(await toggle.isChecked(),true);assert.equal(await thickness.inputValue(),'2');});
 await check('Input stays within 0–5 nm; page has no runtime errors',async()=>{await thickness.fill('8');assert.equal(await thickness.inputValue(),'5');await thickness.fill('-1');assert.equal(await thickness.inputValue(),'0');await thickness.fill('2');assert.deepEqual(errors,[]);});
 await page.screenshot({path:dir+'/substrate-oxide-settings.png',fullPage:true});
 fs.writeFileSync(dir+'/browser.json',JSON.stringify({url,checks,errors},null,2));
}finally{await browser.close();await server.close();}
