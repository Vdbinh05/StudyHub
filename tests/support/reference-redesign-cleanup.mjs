import fs from 'node:fs/promises';
import path from 'node:path';
import {createClient} from '@supabase/supabase-js';

// Run only after final production smoke/metrics; this deletes one verified QA user.
const dir=path.resolve('playwright/.cache/reference-redesign');
const state=JSON.parse(await fs.readFile(path.join(dir,'account.json'),'utf8'));
if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(state.userId))throw new Error('Refused cleanup: invalid disposable identity');
const admin=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const {data,error}=await admin.auth.admin.getUserById(state.userId);
const marker=data.user?.user_metadata?.studyhub_design_qa;
if(error||data.user?.id!==state.userId||typeof marker!=='string'||state.email!==`design-qa-${marker}@studyhub.local`||data.user.email!==state.email||(state.marker&&state.marker!==marker))throw new Error('Refused cleanup: exact disposable marker/email did not match');
const deleted=await admin.auth.admin.deleteUser(state.userId);if(deleted.error)throw new Error('Disposable QA cleanup failed');
const absent=await admin.auth.admin.getUserById(state.userId);
if(absent.data.user||absent.error?.status!==404)throw new Error('Disposable deletion could not be verified by post-delete lookup');
await fs.unlink(path.join(dir,'account.json'));await fs.unlink(path.join(dir,'storage.json'));
await fs.writeFile('docs/audit/reference-redesign/cleanup.json',JSON.stringify({timestamp:new Date().toISOString(),deletedDisposableAccount:true,exactIdentityAndMarkerVerified:true,postDeleteLookupStatus:404,localCredentialFilesRemoved:true},null,2));
console.log('Deleted the exact verified shared QA account and removed its local credential/state files.');
