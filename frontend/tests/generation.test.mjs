import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {renderAdminPage} from '../web/ui.ts';
import {safeAdminDestination} from '../web/contracts.ts';
import {generationPayload,expectedGenerationSize} from '../web/generation-contracts.ts';
import {createGenerationReferences} from '../web/generation-references.ts';
const module=await import('../web/generation-controller.ts').catch(()=>({}));
const png=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,4,0,0,0,4]);
const jpeg=Buffer.from([255,216,255,224]);
const webp=Buffer.from('RIFFxxxxWEBPxxxx');
function environment(responder=()=>response(),ready=Promise.resolve(true)){
 assert.equal(typeof module.createGenerationController,'function');
 let sequence=0;const revoked=[],calls=[];
 class Reader{readAsDataURL(blob){blob.arrayBuffer().then(b=>{this.result='data:'+blob.type+';base64,'+Buffer.from(b).toString('base64');this.onload()})}}
 const win={Agnes:{ready,api:async(path,options)=>{calls.push([path,options]);if(path==='/v1/models')return {data:[{id:'agnes-image-2.5-flash'}]};if(path==='/admin/api/settings')return {defaultSize:'2K'};if(path.endsWith('/content'))return new Blob([png]);return responder(path,options)}},FileReader:Reader,Blob,TextEncoder,AbortController,URL:{createObjectURL(){return 'blob:image/'+(++sequence)},revokeObjectURL(url){revoked.push(url)}},atob};
 const helpers={generationPayload,expectedGenerationSize,createGenerationReferences,generationResultBlob:module.generationResultBlob};
 const controller=module.createGenerationController(win,helpers,()=>{});
 return {controller,calls,revoked,win,helpers};
}
function response(count=3){return {data:[png,jpeg,webp].slice(0,count).map(bytes=>({b64_json:bytes.toString('base64')})),size:'4x4',created:1};}
function taskFor(state,id){return state.tasks.find(task=>task.id===id);}
test('generate is reachable in both navigation and safe login return',()=>{
 const html=renderAdminPage();assert.match(html,/data-section="generate"/);assert.match(html,/data-nav="generate"/);assert.match(html,/data-bottom-nav="generate"/);
 assert.equal(safeAdminDestination('/admin/generate'),'/admin#generate');assert.equal(safeAdminDestination('#generate'),'/admin#generate');
});
test('controller waits for readiness and applies server defaults only once',async()=>{
 let resolve;const env=environment(()=>response(),new Promise(r=>{resolve=r}));
 const pending=env.controller.initialize();assert.equal(env.calls.length,0);resolve(true);await pending;
 assert.equal(env.controller.snapshot().form.tier,'2K');assert.equal(env.controller.snapshot().form.model,'agnes-image-2.5-flash');
 env.controller.setForm({tier:'3K',prompt:'first'});await env.controller.initialize();assert.equal(env.controller.snapshot().form.tier,'3K');
});
test('submit preserves form, sends a budgeted request and starts one completed task',async()=>{
 const env=environment(()=>response());await env.controller.initialize();env.controller.setForm({prompt:'  forest  ',n:1});
 await env.controller.submit();const state=env.controller.snapshot();
 assert.equal(state.form.prompt,'  forest  ');assert.equal(state.tasks.length,1);
 const task=state.tasks[0];assert.equal(task.status,'done');assert.equal(task.results.length,3);assert.equal(task.selected,0);assert.equal(state.selectedTaskId,task.id);
 const request=env.calls.find(x=>x[0].endsWith('/generations'));const payload=JSON.parse(request[1].body);assert.equal(payload.prompt,'forest');assert.equal(payload.response_format,'b64_json');assert.equal(payload.n,1);
 env.controller.selectResult(2);assert.equal(env.controller.snapshot().tasks[0].selected,2);
 env.controller.clearFinished();assert.equal(env.controller.snapshot().tasks.length,0);assert.equal(env.revoked.length,3);
 assert.equal(env.calls.filter(x=>x[1]?.method==='DELETE').length,0);
});
test('concurrent submissions run independently and the form stays editable',async()=>{
 const resolvers=[];const env=environment(()=>new Promise(resolve=>{resolvers.push(resolve)}));
 await env.controller.initialize();
 env.controller.setForm({prompt:'first'});const first=env.controller.submit();
 env.controller.setForm({prompt:'second'});const second=env.controller.submit();
 let state=env.controller.snapshot();
 assert.equal(state.tasks.length,2);
 assert.equal(state.tasks[0].prompt,'second');assert.equal(state.tasks[1].prompt,'first');
 assert.equal(state.tasks[0].status,'running');assert.equal(state.tasks[1].status,'running');
 assert.equal(state.selectedTaskId,state.tasks[0].id);
 env.controller.setForm({prompt:'third'});assert.equal(env.controller.snapshot().form.prompt,'third');
 await env.controller.addURL('https://example.com/ref');assert.equal(env.controller.snapshot().references.length,1);
 resolvers[1](response(1));await second;
 resolvers[0](response(2));await first;
 state=env.controller.snapshot();
 assert.equal(state.tasks[0].status,'done');assert.equal(state.tasks[0].results.length,1);
 assert.equal(state.tasks[1].status,'done');assert.equal(state.tasks[1].results.length,2);
 assert.notEqual(state.tasks[0].results[0].url,state.tasks[1].results[0].url);
});
test('validation failure sets the form error and starts no task',async()=>{
 const env=environment(()=>response());await env.controller.initialize();env.controller.setForm({prompt:'   '});
 await assert.rejects(()=>env.controller.submit(),/提示词/);
 const state=env.controller.snapshot();assert.equal(state.tasks.length,0);assert.match(state.error,/提示词/);
});
test('a failed task records status and message, and retry resubmits its payload',async()=>{
 let fail=true;const payloads=[];
 const env=environment((_path,options)=>{payloads.push(JSON.parse(options.body));if(fail){const error=new Error('upstream rate limited');error.status=429;throw error}return response()});
 await env.controller.initialize();env.controller.setForm({prompt:'rate'});await env.controller.submit();
 let state=env.controller.snapshot();
 assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].status,'failed');
 assert.equal(state.tasks[0].error,'upstream rate limited');assert.equal(state.tasks[0].errorStatus,429);assert.equal(state.tasks[0].results.length,0);
 const id=state.tasks[0].id;fail=false;await env.controller.retry(id);
 state=env.controller.snapshot();
 assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].id,id);assert.equal(state.tasks[0].status,'done');assert.equal(state.tasks[0].results.length,3);
 assert.deepEqual(payloads[1],payloads[0]);
});
test('cancel aborts a running task and marks it canceled',async()=>{
 const env=environment((_path,options)=>new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>{const error=new Error('aborted');error.name='AbortError';reject(error)})}));
 await env.controller.initialize();env.controller.setForm({prompt:'cancel me'});
 const pending=env.controller.submit();const id=env.controller.snapshot().tasks[0].id;
 env.controller.cancel(id);await pending;
 const state=env.controller.snapshot();
 assert.equal(state.tasks[0].status,'canceled');assert.equal(state.tasks[0].error,'已取消');assert.equal(state.tasks[0].results.length,0);
});
test('clear finished tasks frees completed previews and keeps running tasks',async()=>{
 let release;let count=0;
 const env=environment(()=>{count++;if(count===1)return response();return new Promise(resolve=>{release=resolve})});
 await env.controller.initialize();
 env.controller.setForm({prompt:'done first'});await env.controller.submit();
 env.controller.setForm({prompt:'still running'});const pending=env.controller.submit();
 assert.equal(env.controller.snapshot().tasks.length,2);
 env.controller.clearFinished();
 let state=env.controller.snapshot();
 assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].status,'running');assert.equal(state.tasks[0].prompt,'still running');assert.equal(env.revoked.length,3);
 release(response(1));await pending;
 state=env.controller.snapshot();assert.equal(state.tasks[0].status,'done');assert.equal(state.tasks[0].results.length,1);
});
test('reset form clears prompt and references but keeps task results',async()=>{
 const env=environment(()=>response());await env.controller.initialize();
 await env.controller.addFiles([new Blob([png])]);env.controller.setForm({prompt:'keep task'});await env.controller.submit();
 const id=env.controller.snapshot().tasks[0].id;
 env.controller.resetForm();
 const state=env.controller.snapshot();
 assert.equal(state.form.prompt,'');assert.equal(state.references.length,0);
 assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].id,id);assert.equal(state.tasks[0].results.length,3);
 assert.equal(env.revoked.length,1);
});
test('removing a task revokes its previews and selects a remaining task',async()=>{
 const env=environment(()=>response());await env.controller.initialize();
 env.controller.setForm({prompt:'first'});await env.controller.submit();
 env.controller.setForm({prompt:'second'});await env.controller.submit();
 let state=env.controller.snapshot();const [second,first]=state.tasks;
 assert.equal(state.selectedTaskId,second.id);
 env.controller.removeTask(second.id);
 state=env.controller.snapshot();
 assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].id,first.id);assert.equal(state.selectedTaskId,first.id);assert.equal(env.revoked.length,3);
});
test('result selection is scoped to the selected task',async()=>{
 const env=environment(()=>response());await env.controller.initialize();
 env.controller.setForm({prompt:'first'});await env.controller.submit();
 env.controller.setForm({prompt:'second'});await env.controller.submit();
 let state=env.controller.snapshot();const [second,first]=state.tasks;
 env.controller.selectTask(first.id);env.controller.selectResult(2);
 state=env.controller.snapshot();
 assert.equal(taskFor(state,first.id).selected,2);assert.equal(taskFor(state,second.id).selected,0);
});
test('malformed output fails only that task and frees its incomplete previews',async()=>{
 let data=response();const env=environment(()=>data);await env.controller.initialize();
 env.controller.setForm({prompt:'good'});await env.controller.submit();
 const goodURL=env.controller.snapshot().tasks[0].results[0].url;
 data={...response(),data:[{b64_json:png.toString('base64')},{b64_json:'bad!'}]};
 env.controller.setForm({prompt:'bad'});await env.controller.submit();
 const state=env.controller.snapshot();const bad=state.tasks[0],good=state.tasks[1];
 assert.equal(bad.status,'failed');assert.equal(bad.results.length,0);assert.equal(good.results[0].url,goodURL);
 assert.equal(env.revoked.length,1);
 env.controller.dispose();assert.equal(env.revoked.length,4);
});
test('gallery admission appends without changing form or running tasks',async()=>{
 let release;const env=environment(()=>new Promise(resolve=>{release=resolve}));await env.controller.initialize();
 env.controller.setForm({prompt:'unchanged',n:2});await env.controller.addURL('https://example.com/ref');
 await env.controller.addGalleryImage({id:5});await env.controller.addGalleryImage({id:5});
 const pending=env.controller.submit();assert.equal(env.controller.snapshot().tasks[0].status,'running');
 await env.controller.addURL('https://example.com/second');
 const state=env.controller.snapshot();
 assert.equal(state.references.length,3);assert.equal(state.form.prompt,'unchanged');assert.equal(state.form.n,2);assert.equal(state.tasks[0].status,'running');
 release(response());await pending;
});
test('result MIME is determined by PNG/JPEG/WebP bytes, not assumed PNG',async()=>{
 assert.equal(typeof module.generationResultBlob,'function');
 for(const [bytes,mime]of [[png,'image/png'],[jpeg,'image/jpeg'],[webp,'image/webp']])assert.equal(module.generationResultBlob(bytes.toString('base64'),{atob,Blob}).type,mime);
 assert.throws(()=>module.generationResultBlob('invalid!',{atob,Blob}));
 const large=Buffer.alloc(21*1024*1024);png.copy(large);assert.equal(module.generationResultBlob(large.toString('base64'),{atob,Blob}).size,large.length);
});
test('initialization can recover after the bootstrap readiness promise first resolves false',async()=>{
 const env=environment(()=>response(),Promise.resolve(false));
 await env.controller.initialize();assert.equal(env.calls.length,0);
 env.win.Agnes.ready=Promise.resolve(true);
 await env.controller.initialize();
 assert.equal(env.controller.snapshot().initialized,true);
 assert.equal(env.controller.snapshot().form.model,'agnes-image-2.5-flash');
});
test('controller and result decoder are self-contained when embedded',async()=>{
 const env=environment(()=>response());const create=vm.runInNewContext('('+module.createGenerationController.toString()+')',{Promise,Error,Object,Array,Number,Uint8Array,Date});
 const c=create(env.win,{...env.helpers,generationResultBlob:module.generationResultBlob},()=>{});await c.initialize();c.setForm({prompt:'forest'});await c.submit();assert.equal(c.snapshot().tasks[0].results.length,3);c.dispose();
});
