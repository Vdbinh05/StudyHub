import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createDesignFixture } from './design-engineering-fixture.ts';

const stage=process.env.QA_STAGE||'before';
const baseURL=process.env.QA_BASE_URL||'http://localhost:3050';
const root=path.resolve('docs/audit/reference-redesign');
const output=path.join(root,stage);await fs.mkdir(output,{recursive:true});
const statePath=path.resolve('playwright/.cache/reference-redesign/account.json');
const storagePath=path.resolve('playwright/.cache/reference-redesign/storage.json');
await fs.mkdir(path.dirname(statePath),{recursive:true});
const browser=await chromium.launch();
let fixture;
let state;
const report={stage,baseURL,browser:browser.version(),timestamp:new Date().toISOString(),environment:'Chromium desktop emulation, local production Next.js build, unthrottled unless specified; lab measurements, not field CWV.',captures:[],errors:[],interactions:[]};
const setup=await browser.newContext({baseURL});
const page=await setup.newPage();
try{
  if(stage==='before'){
    fixture=await createDesignFixture();await fixture.signIn(page);await fixture.seed(page.request);
    state={userId:fixture.userId,email:fixture.email,password:fixture.password,choiceSetId:fixture.choiceSetId,flashcardSetId:fixture.flashcardSetId,folderId:fixture.folderId};
    await fs.writeFile(statePath,JSON.stringify(state));
    await setup.storageState({path:storagePath});
  } else state=JSON.parse(await fs.readFile(statePath,'utf8'));
  await setup.close();
  for(const [locale,theme] of [['vi','light'],['en','dark']]){
    const context=await browser.newContext({baseURL,storageState:storagePath,colorScheme:theme,recordVideo:{dir:path.join(output,'recordings'),size:{width:1440,height:900}}});
    await context.addInitScript(({locale,theme})=>{localStorage.setItem('studyhub-locale',locale);localStorage.setItem('theme',theme);window.__referenceLab={lcp:0,cls:0,longTasks:[]};try{new PerformanceObserver(l=>{for(const e of l.getEntries())window.__referenceLab.lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__referenceLab.cls+=e.value}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>window.__referenceLab.longTasks.push(...l.getEntries().map(e=>e.duration))).observe({type:'longtask',buffered:true});}catch{}},{locale,theme});
    const p=await context.newPage();
    p.on('pageerror',e=>report.errors.push({route:new URL(p.url()).pathname,error:e.message}));
    p.on('console',m=>{if(m.type()==='error')report.errors.push({route:new URL(p.url()).pathname,error:m.text()})});
    const preferences=await p.request.patch('/api/preferences',{data:{language:locale,theme}});if(!preferences.ok())throw new Error('Could not set fixture preferences');
    for(const width of [1440,390]){
      await p.setViewportSize({width,height:width===1440?900:844});
      for(const [name,route] of [['dashboard','/dashboard'],['library','/library'],['study-set',`/sets/${state.choiceSetId}`],['flashcards',`/sets/${state.flashcardSetId}/flashcards`],['import','/import'],['editor',`/sets/${state.choiceSetId}/edit`],['exam-builder','/exams/new'],['settings','/settings']]){
        await p.goto(route,{waitUntil:'networkidle'});await p.getByRole('main').waitFor();await p.evaluate(()=>document.fonts.ready);
        await p.locator('[data-slot="skeleton"]').first().waitFor({state:'hidden',timeout:15000}).catch(()=>{});
        const file=`${name}-${width}-${theme}-${locale}.png`;
        await p.screenshot({path:path.join(output,file),animations:'disabled'});
        const metrics=await p.evaluate(()=>{const resources=performance.getEntriesByType('resource');return {...window.__referenceLab,jsDecodedBytes:resources.filter(e=>e.initiatorType==='script').reduce((s,e)=>s+e.decodedBodySize,0),jsTransferBytes:resources.filter(e=>e.initiatorType==='script').reduce((s,e)=>s+e.transferSize,0),overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)}});
        report.captures.push({name,width,theme,locale,file,metrics});console.log(`Captured ${stage}/${file}`);
      }
    }
    await p.setViewportSize({width:390,height:844});
    await p.goto(`/sets/${state.flashcardSetId}/flashcards`,{waitUntil:'networkidle'});
    await fs.writeFile(path.join(output,`flashcard-dom-${locale}.txt`),await p.locator('body').innerText());
    await context.close();
  }
  const context=await browser.newContext({baseURL});const p=await context.newPage();
  for(const width of [1440,390]){await p.setViewportSize({width,height:width===1440?900:844});for(const [name,route] of [['landing','/'],['login','/login']]){await p.goto(route,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);await p.screenshot({path:path.join(output,`${name}-${width}-light-vi.png`),animations:'disabled'});}}
  await context.close();
}finally{await browser.close();await fs.writeFile(path.join(output,'capture-report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({stage,captures:report.captures.length,errors:report.errors,fixtureIds:{choiceSetId:state?.choiceSetId,flashcardSetId:state?.flashcardSetId}}));
