import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const output = path.resolve('docs/audit/reference-redesign/reference');
await fs.mkdir(output, {recursive:true});
const browser = await chromium.launch();
const context = await browser.newContext({viewport:{width:1440,height:1000},recordVideo:{dir:output,size:{width:1440,height:1000}}});
const page = await context.newPage();
const findings={url:'https://studyhub.world',browser:browser.version(),observations:[],styles:[],errors:[]};
page.on('pageerror',e=>findings.errors.push(e.message));
async function shot(name){await page.evaluate(()=>Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished)));await page.screenshot({path:path.join(output,name+'.png')});}
async function styles(label){findings.styles.push({label,...await page.evaluate(()=>({
  theme:document.documentElement.className,background:getComputedStyle(document.body).backgroundColor,
  headings:[...document.querySelectorAll('h1,h2')].slice(0,5).map(e=>({text:e.textContent,fontSize:getComputedStyle(e).fontSize,fontWeight:getComputedStyle(e).fontWeight,lineHeight:getComputedStyle(e).lineHeight,fontFamily:getComputedStyle(e).fontFamily})),
  animated:[...document.querySelectorAll('body *')].map(e=>({tag:e.tagName,text:(e.textContent||'').slice(0,70),class:e.className,duration:getComputedStyle(e).animationDuration,name:getComputedStyle(e).animationName,transition:getComputedStyle(e).transition,transitionDuration:getComputedStyle(e).transitionDuration,transform:getComputedStyle(e).transform,background:getComputedStyle(e).backgroundImage,filter:getComputedStyle(e).filter})).filter(e=>e.name!=='none'||e.transitionDuration.split(',').some(d=>parseFloat(d)>0)||e.background!=='none').slice(0,70),
  animations:document.getAnimations().map(a=>({playState:a.playState,timing:a.effect?.getTiming(),keyframes:a.effect?.getKeyframes()})).slice(0,20)
}))});}
await page.goto(findings.url,{waitUntil:'networkidle',timeout:60000});
await shot('desktop-dark-hero');await styles('desktop-dark');
await page.getByRole('button',{name:'Study',exact:true}).first().hover();
await shot('desktop-study-hover');
await page.getByRole('button',{name:'Study',exact:true}).first().click();
findings.observations.push({event:'Study click',visibleText:(await page.locator('body').innerText()).slice(0,1500)});
await shot('desktop-study-menu');
await page.keyboard.press('Escape');
await page.getByRole('button',{name:'Is StudyHub free to use?',exact:true}).scrollIntoViewIfNeeded();
await page.getByRole('button',{name:'Is StudyHub free to use?',exact:true}).click();
await shot('desktop-faq-open');await styles('faq-open');
await page.getByRole('button',{name:/Current theme/}).first().click();
await page.evaluate(()=>window.scrollTo(0,0));
await shot('desktop-theme-after-toggle');await styles('desktop-after-theme-cycle');
await page.getByRole('button',{name:'Sign In',exact:true}).click();
await page.waitForLoadState('networkidle');
await page.getByText('Welcome to StudyHub',{exact:true}).waitFor();
findings.observations.push({event:'Sign in',url:page.url(),text:(await page.locator('body').innerText()).slice(0,3000)});
await shot('desktop-sign-in');await styles('sign-in');
await page.setViewportSize({width:390,height:844});
await page.goto(findings.url,{waitUntil:'networkidle',timeout:60000});
await shot('mobile-hero');await styles('mobile');
await page.getByRole('button',{name:'Open menu',exact:true}).click();
await shot('mobile-menu');
findings.observations.push({event:'Mobile menu',text:(await page.locator('body').innerText()).slice(0,1700)});
await page.keyboard.press('Escape');
await fs.writeFile(path.join(output,'inspection.json'),JSON.stringify(findings,null,2));
await context.close();await browser.close();
console.log(JSON.stringify({screenshots:9,output,observations:findings.observations,errors:findings.errors}));
