import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';

const stage=process.env.QA_STAGE||'before';
const baseURL=process.env.QA_BASE_URL||'http://localhost:3050';
const output=path.resolve('docs/audit/reference-redesign',stage);await fs.mkdir(output,{recursive:true});
const fixture=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();
const context=await browser.newContext({baseURL,storageState:'playwright/.cache/reference-redesign/storage.json',viewport:{width:390,height:844}});
const p=await context.newPage();
const report={stage,baseURL,browser:browser.version(),environment:'390x844 Chromium emulation; local production build; same disposable data; 5 samples/interaction; warm cache; programmatic native DOM click to second animation frame (paint opportunity), not INP or hardware input latency.',samples:[],navigations:[],traceSummary:{}};
try{
  await p.request.patch('/api/preferences',{data:{language:'vi',theme:'light',reduced_motion:false}});
  await context.addInitScript(()=>{localStorage.setItem('studyhub-locale','vi');localStorage.setItem('theme','light');window.__referenceMetrics={lcp:0,cls:0,longTasks:[]};new PerformanceObserver(l=>{for(const e of l.getEntries())window.__referenceMetrics.lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__referenceMetrics.cls+=e.value}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>window.__referenceMetrics.longTasks.push(...l.getEntries().map(e=>e.duration))).observe({type:'longtask',buffered:true});});
  // The recording intentionally navigates cards. Restore this disposable deck's
  // initial study position before comparable samples; this is excluded warm-up.
  if(stage!=='before'){
    await p.goto('/dashboard',{waitUntil:'networkidle'});
    await p.goto(`/sets/${fixture.flashcardSetId}/flashcards?fresh=1`,{waitUntil:'networkidle'});
    await p.locator('[data-flashcard]').waitFor();
    report.warmup='Dashboard preference hydration and fresh launch of disposable test deck; not timed.';
  }
  for(const [name,route] of [['library','/library'],['flashcards',`/sets/${fixture.flashcardSetId}/flashcards`]]){
    for(let i=0;i<5;i++){
      await p.goto(route,{waitUntil:'networkidle'});
      report.navigations.push({name,sample:i+1,...await p.evaluate(()=>({...window.__referenceMetrics,jsDecodedBytes:performance.getEntriesByType('resource').filter(e=>e.initiatorType==='script').reduce((s,e)=>s+e.decodedBodySize,0)}))});
    }
  }
  for(const cpuRate of [1,4]){
    const cdp=await context.newCDPSession(p);await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpuRate});
    const tracing=[];cdp.on('Tracing.dataCollected',({value})=>tracing.push(...value));
    await cdp.send('Tracing.start',{categories:'toplevel,devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing,loading',options:'record-as-much-as-possible',transferMode:'ReportEvents'});
    await p.goto(`/sets/${fixture.flashcardSetId}/flashcards`,{waitUntil:'networkidle'});
    for(let i=0;i<5;i++){
      const result=await p.evaluate(async()=>{const article=document.querySelector('article');const readSide=()=>article.dataset.side||article.firstElementChild.style.transform;const button=[...article.querySelectorAll('button')].find(e=>e.closest('[aria-hidden]')?.getAttribute('aria-hidden')!=='true'&&/Lật|Flip/.test(e.textContent));if(!button)throw new Error('No visible semantic flip control in article');const controlName=button.textContent.trim();const sideBefore=readSide();const before=performance.now();button.click();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return {durationMs:performance.now()-before,controlName,sideBefore,sideAfter:readSide()}});
      if(result.sideBefore===result.sideAfter)throw new Error('Measured flip did not change functional side');
      report.samples.push({name:'flashcard-flip-paint-opportunity',cpuRate,sample:i+1,...result});
    }
    await p.goto('/library',{waitUntil:'networkidle'});
    for(let i=0;i<5;i++){
      await p.getByRole('combobox',{name:/lọc|filter/i}).first().click();
      const options=p.getByRole('option');await options.first().waitFor();
      const ms=await p.evaluate(async(i)=>{const before=performance.now();const options=[...document.querySelectorAll('[role="option"]')];options[i%2===0?Math.min(1,options.length-1):0].click();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-before},i);
      report.samples.push({name:'library-filter-paint-opportunity',cpuRate,sample:i+1,durationMs:ms});
    }
    const end=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');await end;
    await fs.writeFile(path.join(output,`interaction-trace-cpu${cpuRate}.json.gz`),gzipSync(JSON.stringify({traceEvents:tracing})));
    const mainThreads=new Set(tracing.filter(e=>e.name==='thread_name'&&e.args?.name==='CrRendererMain').map(e=>`${e.pid}:${e.tid}`));
    const frames=tracing.filter(e=>e.name==='RunTask'&&e.ph==='X'&&mainThreads.has(`${e.pid}:${e.tid}`));
    const layouts=tracing.filter(e=>e.name==='Layout'&&e.ph==='X'&&mainThreads.has(`${e.pid}:${e.tid}`));
    report.traceSummary[`cpu${cpuRate}`]={scope:'Renderer main threads across route loads plus interactions',longTasks:frames.length?frames.filter(e=>e.dur>50000).length:null,maxTaskMs:frames.length?Math.max(...frames.map(e=>(e.dur||0)/1000)):null,layoutEvents:layouts.length,layoutTimeMs:layouts.reduce((s,e)=>s+(e.dur||0)/1000,0),events:tracing.length};
    await cdp.detach();
  }
}finally{await browser.close();await fs.writeFile(path.join(output,'performance-report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report));
