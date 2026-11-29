import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';

const baseURL='https://studyhub.bynh.id.vn';
const output=path.resolve('docs/audit/reference-redesign/production-after');await fs.mkdir(output,{recursive:true});
const fixture=JSON.parse(await fs.readFile('playwright/.cache/reference-redesign/account.json','utf8'));
const browser=await chromium.launch();
const report={baseURL,expectedDeploymentId:process.env.QA_DEPLOYMENT_ID||null,browser:browser.version(),timestamp:new Date().toISOString(),checks:[],interactions:[],errors:[],networkErrors:[]};
function observe(p){p.on('pageerror',e=>report.errors.push(e.message));p.on('console',m=>{if(m.type()==='error')report.errors.push(m.text())});p.on('response',r=>{if(r.status()>=400&&new URL(r.url()).pathname.startsWith('/api/'))report.networkErrors.push({path:new URL(r.url()).pathname.replace(fixture.choiceSetId,'{choiceSet}').replace(fixture.flashcardSetId,'{flashcardSet}'),status:r.status()})})}
const publicContext=await browser.newContext({baseURL,viewport:{width:1440,height:900},colorScheme:'light'});
const entry=await publicContext.newPage();observe(entry);
try{
 await entry.goto('/',{waitUntil:'networkidle'});await expect(entry.getByRole('heading',{name:/Học theo nhịp/})).toBeVisible();await entry.screenshot({path:path.join(output,'landing-1440-light-vi.png'),animations:'disabled'});
 await entry.getByRole('button',{name:/Chuyển ngôn ngữ giao diện|Switch interface language/}).click();await expect(entry.locator('html')).toHaveAttribute('lang','en');await entry.reload({waitUntil:'networkidle'});await expect(entry.locator('html')).toHaveAttribute('lang','en');
 await entry.getByRole('button',{name:/Switch interface language/}).click();
 await entry.getByRole('button',{name:/Đổi giao diện|Switch color theme/}).click();await entry.getByRole('menuitemradio',{name:/Tối|Dark/}).click();await expect(entry.locator('html')).toHaveClass(/dark/);await entry.reload({waitUntil:'networkidle'});await expect(entry.locator('html')).toHaveClass(/dark/);
 await entry.getByRole('button',{name:/Đổi giao diện|Switch color theme/}).click();await entry.getByRole('menuitemradio',{name:/Sáng|Light/}).click();
 report.interactions.push({name:'Public language/theme controls and refresh persistence',passed:true});
 await entry.goto('/login',{waitUntil:'networkidle'});await entry.screenshot({path:path.join(output,'login-1440-light-vi.png'),animations:'disabled'});await entry.locator('#login-email').fill(fixture.email);await entry.locator('#login-password').fill(fixture.password);await entry.getByRole('button',{name:/^đăng nhập$|^sign in$/i}).click();await entry.waitForURL('**/dashboard',{timeout:45000});
 const authState=await publicContext.storageState();await publicContext.close();
 for(const locale of ['vi','en'])for(const theme of ['light','dark']){
  const context=await browser.newContext({baseURL,storageState:authState,colorScheme:theme});
  await context.addInitScript(({locale,theme})=>{localStorage.setItem('studyhub-locale',locale);localStorage.setItem('theme',theme)},{locale,theme});
  const p=await context.newPage();observe(p);
  const pref=await p.request.patch('/api/preferences',{data:{language:locale,theme,reduced_motion:false}});expect(pref.ok()).toBeTruthy();
  for(const width of [1440,390]){
   await p.setViewportSize({width,height:width===1440?900:844});
   for(const [name,route] of [['dashboard','/dashboard'],['library','/library'],['study-set',`/sets/${fixture.choiceSetId}`],['flashcards',`/sets/${fixture.flashcardSetId}/flashcards`],['editor',`/sets/${fixture.choiceSetId}/edit`],['import','/import']]){
    await p.goto(route,{waitUntil:'networkidle'});await p.getByRole('main').waitFor();await p.evaluate(()=>document.fonts.ready);if(name==='flashcards')await p.locator('[data-flashcard]').waitFor();
    await expect(p.locator('html')).toHaveAttribute('lang',locale);expect(await p.locator('html').evaluate(e=>e.classList.contains('dark'))).toBe(theme==='dark');
    const overflow=await p.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-innerWidth));expect(overflow).toBe(0);report.checks.push({name,width,locale,theme,overflow});
    if(locale==='vi'&&theme==='light'&&['dashboard','library','flashcards'].includes(name))await p.screenshot({path:path.join(output,`${name}-${width}-${theme}-${locale}.png`),animations:'disabled'});
   }
  }
  await p.goto('/dashboard',{waitUntil:'networkidle'});const create=p.getByRole('button',{name:/Tạo mới|Quick create/});await create.click();await expect(p.getByRole('menu')).toBeVisible();await p.keyboard.press('Escape');await expect(create).toBeFocused();
  const personal=p.getByRole('button',{name:/^Cá nhân$|^Personal$/});await personal.click();await expect(p.getByRole('dialog')).toBeVisible();await p.keyboard.press('Escape');await expect(personal).toBeFocused();
  await p.goto(`/sets/${fixture.flashcardSetId}/flashcards`,{waitUntil:'networkidle'});await p.locator('[data-flashcard]').waitFor();await p.keyboard.press('Space');await expect(p.locator('[data-flashcard]')).toHaveAttribute('data-side','back');await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowRight');await expect(p.getByText('Practice',{exact:true})).toBeVisible();await p.reload({waitUntil:'networkidle'});await p.locator('[data-flashcard]').waitFor();await expect(p.locator('html')).toHaveAttribute('lang',locale);expect(await p.locator('html').evaluate(e=>e.classList.contains('dark'))).toBe(theme==='dark');
  report.interactions.push({name:'Quick create, personal sheet, rapid flip/navigation, refresh preferences',locale,theme,passed:true});
  await context.close();console.log(`Production smoke passed ${locale}/${theme}`);
 }
}finally{await browser.close();await fs.writeFile(path.join(output,'smoke-report.json'),JSON.stringify(report,null,2));}
expect(report.errors).toEqual([]);expect(report.networkErrors).toEqual([]);
console.log(JSON.stringify({checks:report.checks.length,interactionGroups:report.interactions.length,errors:report.errors,networkErrors:report.networkErrors}));
