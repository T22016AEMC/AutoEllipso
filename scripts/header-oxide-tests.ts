import assert from 'node:assert/strict';import fs from 'node:fs';import {execFileSync} from 'node:child_process';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {SubstrateOxideControls} from '../src/components/SubstrateOxideControls';
import {createUserProject} from '../src/data/userProjects';import {createSiO2OnSiProject} from '../src/data/defaultProjects';
const results:{name:string;passed:boolean;error?:string}[]=[];
function test(name:string,run:()=>void){try{run();results.push({name,passed:true});console.log('PASS',name);}catch(e){results.push({name,passed:false,error:String(e)});console.error('FAIL',name,e);}}
const props=(substrate:ReturnType<typeof createUserProject>['substrate'],onChange=(_:typeof substrate)=>{})=>({substrate,onChange});
function descendants(n:any):any[]{return Array.isArray(n)?n.flatMap(descendants):n&&typeof n==='object'?[n,...descendants(n.props?.children)]:[];}
test('Existing standard and new-project checkbox defaults retain their original sources',()=>{
 for(const p of [createSiO2OnSiProject(),createUserProject()]){const nodes=descendants(SubstrateOxideControls(props(p.substrate))),checkbox=nodes.find(n=>n.props?.['aria-label']==='基板氧化層'),details=nodes.find(n=>n.props?.className==='oxide-details space-y-2');assert.equal(checkbox.props.checked,p.substrate.oxide?.enabled??false);assert.equal(checkbox.props['aria-expanded'],checkbox.props.checked);assert.equal(details.props.hidden,!checkbox.props.checked);assert.equal(checkbox.props['aria-controls'],details.props.id);}
});
test('Off/on/off only changes the existing enabled value, preserving every oxide parameter',()=>{
 const p=createUserProject();p.substrate.oxide={...p.substrate.oxide!,enabled:false,thicknessNm:1.7,fit:true,minNm:.3,maxNm:8.5,userSet:true};const initial=structuredClone(p.substrate);
 for(const enabled of [true,false]){let next=p.substrate;const tree=SubstrateOxideControls(props(p.substrate,s=>next=s)),checkbox=descendants(tree).find(n=>n.props?.['aria-label']==='基板氧化層');checkbox.props.onChange({target:{checked:enabled}});assert.deepEqual(next,{...initial,oxide:{...initial.oxide!,enabled}});p.substrate=next;}
});
test('Hidden details remain mounted with the same values; rendering never mutates project data',()=>{
 const p=createUserProject();p.substrate.oxide!.enabled=false;const before=structuredClone(p);let calls=0;
 const html=renderToStaticMarkup(createElement(SubstrateOxideControls,{...props(p.substrate,()=>calls++),testId:'test-oxide',prefix:'測試：'}));assert.match(html,/aria-expanded="false"/);assert.match(html,/aria-controls="test-oxide-details"/);assert.match(html,/id="test-oxide-details"[^>]*hidden=""/);assert.match(html,/氧化層材料/);assert.match(html,/value="1"/);assert.equal(calls,0);assert.deepEqual(p,before);
});
function mediaBlocks(s:string){const result:string[]=[];for(let i=s.indexOf('@media');i>=0;i=s.indexOf('@media',i)){const start=i,brace=s.indexOf('{',start);let depth=1;i=brace+1;for(;i<s.length&&depth;i++){if(s[i]==='{')depth++;else if(s[i]==='}')depth--;}result.push(s.slice(start,i));}return result;}
test('Every existing media rule and the mobile workspace navigation are byte-identical',()=>{
 const css=fs.readFileSync('src/index.css','utf8').replaceAll('\r\n','\n'),old=execFileSync('git',['show','4d7b346:src/index.css'],{encoding:'utf8'}).replaceAll('\r\n','\n');const before=mediaBlocks(old),after=mediaBlocks(css);assert.deepEqual(after.slice(0,before.length),before);assert.equal(after.length-before.length,2);for(const block of after.slice(before.length))assert.match(block,/^@media \(min-width: 900px\)/);
 const nav=(s:string)=>s.replaceAll('\r\n','\n').split('\n').find(l=>l.includes('<nav className="ui1-surface mobile-workspace-nav"'));
 assert.equal(nav(fs.readFileSync('src/App.tsx','utf8')),nav(execFileSync('git',['show','4d7b346:src/App.tsx'],{encoding:'utf8'}).replaceAll('\r\n','\n')));
});
test('Project naming and version semantics remain unchanged',()=>{
 assert.equal(fs.readFileSync('src/data/userProjects.ts','utf8').replaceAll('\r\n','\n'),execFileSync('git',['show','4d7b346:src/data/userProjects.ts'],{encoding:'utf8'}).replaceAll('\r\n','\n'));
 assert.match(fs.readFileSync('src/components/TopToolbar.tsx','utf8'),/<p className="brand-version">V\{APP_VERSION\} · \{BUILD_COMMIT.slice\(0,7\)\}<\/p>/);
});
const d='.qa/header_oxide';fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/unit-tests.json',JSON.stringify(results,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
