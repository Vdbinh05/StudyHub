import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';

const stage=process.env.QA_STAGE||'production-before';
const output=path.resolve('docs/audit/reference-redesign',stage);await fs.mkdir(output,{recursive:true});
const state=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();
const context=await browser.newContext({baseURL:'https://studyhub.bynh.id.vn',viewport:{width:1440,height:900}});
const p=await context.newPage();const report={stage,baseURL:'https://studyhub.bynh.id.vn',browser:browser.version(),captures:[],errors:[],responses:[]};
p.on('pageerror',e=>report.errors.push(e.message));p.on('console',m=>{if(m.type()==='error')report.errors.push(m.text())});
try{
  await p.goto('/',{waitUntil:'networkidle'});await p.screenshot({path:path.join(output,'landing-1440-light-vi.png'),animations:'disabled'});
  await p.goto('/login',{waitUntil:'networkidle'});await p.locator('#login-email').fill(state.email);await p.locator('#login-password').fill(state.password);await p.getByRole('button',{name:/^đăng nhập$|^sign in$/i}).click();await p.waitForURL('**/dashboard',{timeout:45000});
  const pref=await p.request.patch('/api/preferences',{data:{language:'vi',theme:'light'}});if(!pref.ok())throw new Error('Production preferences failed');
  for(const width of [1440,390]){
    await p.setViewportSize({width,height:width===1440?900:844});
    for(const [name,route] of [['dashboard','/dashboard'],['library','/library'],['flashcards',`/sets/${state.flashcardSetId}/flashcards`]]){
      await p.goto(route,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);
      await p.screenshot({path:path.join(output,`${name}-${width}-light-vi.png`),animations:'disabled'});
      report.captures.push({name,width,overflow:await p.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-innerWidth))});
    }
  }
}finally{await browser.close();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report));
