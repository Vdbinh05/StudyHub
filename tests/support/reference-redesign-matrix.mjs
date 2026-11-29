import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';

const baseURL=process.env.QA_BASE_URL||'http://localhost:3053';
const output=path.resolve('docs/audit/reference-redesign/after');await fs.mkdir(output,{recursive:true});
const state=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();
const report={baseURL,browser:browser.version(),environment:'Real Chromium rendering with emulated viewports; no physical-device claim.',checks:[],errors:[],headerOverlaps:[]};
try{
 for(const locale of ['vi','en'])for(const theme of ['light','dark']){
  const context=await browser.newContext({baseURL,storageState:'playwright/.cache/reference-redesign/storage.json',colorScheme:theme});
  await context.addInitScript(({locale,theme})=>{localStorage.setItem('studyhub-locale',locale);localStorage.setItem('theme',theme)},{locale,theme});
  const p=await context.newPage();p.on('pageerror',e=>report.errors.push({locale,theme,error:e.message}));p.on('console',m=>{if(m.type()==='error')report.errors.push({locale,theme,error:m.text()})});
  const pref=await p.request.patch('/api/preferences',{data:{language:locale,theme,reduced_motion:false}});if(!pref.ok())throw new Error('Could not prepare matrix preferences');
  for(const [name,route] of [['dashboard','/dashboard'],['library','/library'],['set',`/sets/${state.choiceSetId}`],['flashcards',`/sets/${state.flashcardSetId}/flashcards`],['import','/import'],['editor',`/sets/${state.choiceSetId}/edit`],['exam-builder','/exams/new'],['settings','/settings'],['landing','/'],['login','/login']]){
   await p.goto(route,{waitUntil:'networkidle'});await p.getByRole('main').waitFor();await p.evaluate(()=>document.fonts.ready);
   if(name==='flashcards')await p.locator('[data-flashcard]').waitFor();
   for(const width of [320,360,375,390,430,768,1024,1440]){
    await p.setViewportSize({width,height:width>=768?900:844});
    const check=await p.evaluate(()=>({overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),language:document.documentElement.lang,dark:document.documentElement.classList.contains('dark')}));
    report.checks.push({name,locale,theme,width,...check});
    if(width===320){
     const overlaps=await p.evaluate(()=>{const controls=[...document.querySelectorAll('header a,header button')].map(e=>({e,r:e.getBoundingClientRect(),name:e.getAttribute('aria-label')||e.textContent.trim()})).filter(o=>o.r.width>0&&o.r.height>0);const result=[];for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){const a=controls[i],b=controls[j];if(a.e.contains(b.e)||b.e.contains(a.e))continue;const x=Math.min(a.r.right,b.r.right)-Math.max(a.r.left,b.r.left);const y=Math.min(a.r.bottom,b.r.bottom)-Math.max(a.r.top,b.r.top);if(x>1&&y>1)result.push({first:a.name,second:b.name,width:x,height:y})}return result});
     report.headerOverlaps.push(...overlaps.map(overlap=>({name,locale,theme,...overlap})));
    }
   }
   console.log(`Checked ${name} ${locale}/${theme} at8 widths`);
  }
  await context.close();
 }
}finally{await browser.close();await fs.writeFile(path.join(output,'responsive-matrix.json'),JSON.stringify(report,null,2));}
const failures=report.checks.filter(c=>c.overflow>0||c.language!==c.locale||c.dark!==(c.theme==='dark'));
console.log(JSON.stringify({checks:report.checks.length,failures,errors:report.errors,headerOverlaps:report.headerOverlaps}));
if(failures.length||report.errors.length||report.headerOverlaps.length)process.exitCode=1;
