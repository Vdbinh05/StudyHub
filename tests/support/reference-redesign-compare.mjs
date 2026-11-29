import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from '@playwright/test';

const dir=path.resolve('docs/audit/reference-redesign/comparisons');await fs.mkdir(dir,{recursive:true});
const pairs=[['dashboard','dashboard-1440-light-vi.png','Dashboard · 1440 × 900 · Vietnamese · Light',1440,900],['library','library-1440-light-vi.png','Library · 1440 × 900 · Vietnamese · Light',1440,900],['flashcards','flashcards-390-light-vi.png','Flashcards · 390 × 844 · Vietnamese · Light',390,844],['landing','landing-1440-light-vi.png','Landing · 1440 × 900 · Vietnamese · Light',1440,900]];
const browser=await chromium.launch();
try{for(const [name,file,label,width,height]of pairs){
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>${label} — comparison</title><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#edf1f7;color:#182748;font:16px system-ui,sans-serif}h1{margin:0 0 20px;font-size:24px;font-weight:600}main{display:grid;grid-template-columns:repeat(2,${width}px);gap:24px}figure{margin:0}figcaption{font-weight:600;line-height:24px;padding:0 0 12px}img{display:block;width:${width}px;height:${height}px;object-fit:contain;background:white;outline:1px solid #ccd5e5}</style><h1>${label}</h1><main><figure><figcaption>Before</figcaption><img alt="Baseline ${name}" src="../before/${file}"></figure><figure><figcaption>After</figcaption><img alt="Redesigned ${name}" src="../after/${file}"></figure></main></html>`;
 const htmlPath=path.join(dir,`${name}.html`);await fs.writeFile(htmlPath,html);
 const p=await browser.newPage({viewport:{width:width*2+72,height:height+124}});await p.goto(pathToFileURL(htmlPath).href);await p.screenshot({path:path.join(dir,`${name}.png`),fullPage:true});await p.close();
 console.log(`Rendered paired comparison ${name}.png`);
}}finally{await browser.close()}
