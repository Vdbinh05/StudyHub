import fs from 'node:fs/promises';
import {chromium} from '@playwright/test';

const fixture=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();const context=await browser.newContext({baseURL:'https://studyhub.bynh.id.vn',viewport:{width:1440,height:900}});
await context.addInitScript(()=>{window.__attributedLcp=null;new PerformanceObserver(l=>{for(const e of l.getEntries())window.__attributedLcp={startTime:e.startTime,renderTime:e.renderTime,loadTime:e.loadTime,tag:e.element?.tagName,text:e.element?.textContent?.slice(0,100)}}).observe({type:'largest-contentful-paint',buffered:true})});
const p=await context.newPage();const report={purpose:'Follow-up attribution for initial post-deploy desktop library LCP increase; retained separately, never replaces initial three samples.',baseURL:'https://studyhub.bynh.id.vn',browser:browser.version(),samples:[]};
try{
 await p.goto('/login',{waitUntil:'networkidle'});await p.locator('#login-email').fill(fixture.email);await p.locator('#login-password').fill(fixture.password);await p.getByRole('button',{name:/^đăng nhập$|^sign in$/i}).click();await p.waitForURL('**/dashboard',{timeout:45000});await p.request.patch('/api/preferences',{data:{language:'vi',theme:'light'}});
 for(let sample=1;sample<=3;sample++){
  await p.goto('/library',{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);
  report.samples.push({sample,...await p.evaluate(()=>({lcp:window.__attributedLcp,ttfbMs:performance.getEntriesByType('navigation')[0].responseStart,api:performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname.startsWith('/api/')).map(r=>({path:new URL(r.name).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi,'{uuid}'),startTime:r.startTime,duration:r.duration,responseStart:r.responseStart}))}))});
 }
}finally{await browser.close();await fs.writeFile('docs/audit/reference-redesign/production-after/lcp-attribution.json',JSON.stringify(report,null,2));}
console.log(JSON.stringify(report));
