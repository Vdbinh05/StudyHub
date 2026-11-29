import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';

const stage=process.env.QA_STAGE||'production-before';
const output=path.resolve('docs/audit/reference-redesign',stage);await fs.mkdir(output,{recursive:true});
const fixture=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();const baseURL='https://studyhub.bynh.id.vn';
const context=await browser.newContext({baseURL,colorScheme:'light'});
await context.addInitScript(()=>{localStorage.setItem('studyhub-locale','vi');localStorage.setItem('theme','light');window.__productionLab={lcpMs:0,cls:0,longTasks:[]};new PerformanceObserver(l=>{for(const e of l.getEntries())window.__productionLab.lcpMs=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__productionLab.cls+=e.value}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>window.__productionLab.longTasks.push(...l.getEntries().map(e=>e.duration))).observe({type:'longtask',buffered:true});});
const p=await context.newPage();const report={stage,baseURL,browser:browser.version(),timestamp:new Date().toISOString(),environment:'Chromium on Windows host, no artificial CPU/network throttle; production over actual network, same disposable data. Three sequential navigations per route/viewport, warm browser cache within context. Lab observations, not field CWV; network variability applies.',samples:[],errors:[]};
p.on('pageerror',e=>report.errors.push(e.message));p.on('console',m=>{if(m.type()==='error')report.errors.push(m.text())});
try{
 await p.goto('/login',{waitUntil:'networkidle'});await p.locator('#login-email').fill(fixture.email);await p.locator('#login-password').fill(fixture.password);await p.getByRole('button',{name:/^đăng nhập$|^sign in$/i}).click();await p.waitForURL('**/dashboard',{timeout:45000});
 await p.request.patch('/api/preferences',{data:{language:'vi',theme:'light',reduced_motion:false}});
 await p.goto('/dashboard',{waitUntil:'networkidle'});
 for(const width of [390,1440]){
  await p.setViewportSize({width,height:width===390?844:900});
  for(const [name,route] of [['library','/library'],['flashcards',`/sets/${fixture.flashcardSetId}/flashcards`],['landing','/']]){
   for(let sample=1;sample<=3;sample++){
    await p.goto(route,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);
    const metrics=await p.evaluate(()=>({...window.__productionLab,ttfbMs:performance.getEntriesByType('navigation')[0].responseStart,jsDecodedBytes:performance.getEntriesByType('resource').filter(e=>e.initiatorType==='script').reduce((sum,e)=>sum+e.decodedBodySize,0)}));
    report.samples.push({name,width,sample,...metrics});
   }
   console.log(`Production ${stage}: measured ${name} at ${width}px`);
  }
 }
}finally{await browser.close();await fs.writeFile(path.join(output,'performance-report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({stage,samples:report.samples.length,errors:report.errors}));
