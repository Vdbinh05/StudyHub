import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';

const baseURL=process.env.QA_BASE_URL||'http://localhost:3053';
const dir=path.resolve('docs/audit/reference-redesign/after');await fs.mkdir(dir,{recursive:true});
const fixture=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();
const context=await browser.newContext({baseURL,storageState:'playwright/.cache/reference-redesign/storage.json',viewport:{width:390,height:844},recordVideo:{dir,size:{width:390,height:844}}});
const p=await context.newPage();const video=p.video();
async function settle(){await p.evaluate(()=>Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished)))}
try{
 await p.request.patch('/api/preferences',{data:{language:'vi',theme:'light',reduced_motion:false}});
 await p.goto('/dashboard',{waitUntil:'networkidle'});
 await p.getByRole('button',{name:/^Cá nhân$/}).click();await p.getByRole('dialog').waitFor();await settle();await p.keyboard.press('Escape');
 await p.goto(`/sets/${fixture.flashcardSetId}/flashcards`,{waitUntil:'networkidle'});await p.locator('[data-flashcard]').waitFor();await settle();
 await p.keyboard.press('Space');await settle();
 await p.keyboard.press('Space');await p.keyboard.press('ArrowRight');await p.keyboard.press('Space');await settle();
 await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowRight');await settle();
 await p.locator('summary').click();await settle();
 await p.locator('summary').click();await settle();
}finally{await context.close();const source=await video.path();await fs.rename(source,path.join(dir,'flashcard-interactions.webm'));await browser.close()}
console.log('Recorded real mobile shell, flip, rapid navigation, and deck disclosure interactions.');
