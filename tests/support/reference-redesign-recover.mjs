import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {chromium} from '@playwright/test';

// One exact disposable baseline set only. No user enumeration.
const choiceSetId='ea24a4ff-3cb7-4e19-bb52-10a89396250a';
const flashcardSetId='63f9bfd9-e96f-41d1-9e71-fff941ae597e';
const admin=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const {data:sets,error}=await admin.from('study_sets').select('id,owner_id,folder_id').in('id',[choiceSetId,flashcardSetId]);
if(error||sets?.length!==2||sets[0].owner_id!==sets[1].owner_id)throw new Error('Baseline fixture identity lookup failed');
const userId=sets[0].owner_id;
const {data:account,error:readError}=await admin.auth.admin.getUserById(userId);
const marker=account.user?.user_metadata?.studyhub_design_qa;
if(readError||typeof marker!=='string'||!/^[0-9a-f-]{36}$/.test(marker)||account.user.email!==`design-qa-${marker}@studyhub.local`)throw new Error('Refused fixture recovery: exact disposable identity not verified');
const password=`ShQA!${randomUUID()}a9`;
const updated=await admin.auth.admin.updateUserById(userId,{password});if(updated.error)throw new Error('Fixture recovery failed');
const state={userId,email:account.user.email,password,choiceSetId,flashcardSetId,folderId:sets[0].folder_id,marker};
const dir=path.resolve('playwright/.cache/reference-redesign');await fs.mkdir(dir,{recursive:true});
await fs.writeFile(path.join(dir,'account.json'),JSON.stringify(state));
const browser=await chromium.launch();const context=await browser.newContext({baseURL:'http://localhost:3051'});
try{const p=await context.newPage();await p.goto('/login');await p.locator('#login-email').fill(state.email);await p.locator('#login-password').fill(password);await p.getByRole('button',{name:/^đăng nhập$|^sign in$/i}).click();await p.waitForURL('**/dashboard',{timeout:45000});await context.storageState({path:path.join(dir,'storage.json')});}finally{await browser.close()}
console.log('Exact disposable baseline account recovered; credentials/state persisted only in gitignored playwright/.cache/reference-redesign.');
