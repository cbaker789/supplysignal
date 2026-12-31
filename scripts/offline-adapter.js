// Standalone demo only. The server application uses the authenticated Worker API.
const offlineDB = new Promise((resolve,reject)=>{const request=indexedDB.open('SupplySignalBrowserDemo',1);request.onupgradeneeded=()=>{request.result.createObjectStore('workspace');request.result.createObjectStore('documents',{keyPath:'id'});};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(new Error('Browser storage is unavailable. Open the server version of SupplySignal.'));});
async function offlineRead(store,key){const db=await offlineDB;return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly');const req=key===undefined?tx.objectStore(store).getAll():tx.objectStore(store).get(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function offlinePut(store,value,key){const db=await offlineDB;return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');const s=tx.objectStore(store);key===undefined?s.put(value):s.put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
async function offlineMutate(fn){const db=await offlineDB;return new Promise((resolve,reject)=>{const tx=db.transaction('workspace','readwrite'),store=tx.objectStore('workspace'),req=store.get('current');let result;req.onsuccess=()=>{try{result=fn(req.result);store.put(result,'current');}catch(error){tx.abort();reject(error);}};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);});}
const offlineJson=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const nativeFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async(input,options={})=>{
  const path=String(input);if(!path.startsWith('/api/'))return nativeFetch(input,options);
  try{
    if(path==='/api/auth/session')return offlineJson({mode:'offline'});
    let record=await offlineRead('workspace','current');
    if(!record){record={state:demoState(),revision:0};await offlinePut('workspace',record,'current');}
    if(path==='/api/bootstrap')return offlineJson({...record,orders:analyzeAll(record.state),documents:(await offlineRead('documents')).map(({file,...meta})=>meta).reverse(),user:{email:'Browser demo'},capabilities:{extraction:false,hosted:false,offline:true}});
    if(path==='/api/assistant')return offlineJson(quickAnswer(analyzeAll(record.state),JSON.parse(options.body).question));
    if(path==='/api/command'){
      const data=JSON.parse(options.body);
      const next=await offlineMutate(current=>{if(current.revision!==data.revision)throw new AppError('This demo changed in another tab. Reload before saving.',409);let state;if(data.command==='demo'){if(current.state.orders.length)throw new AppError('Clear existing orders before loading the sample.');state=demoState();}else state=applyCommand(current.state,data.command,data.payload,'Browser demo');return{state,revision:current.revision+1};});
      return offlineJson({...next,orders:analyzeAll(next.state)});
    }
    if(path==='/api/documents'&&options.method==='POST'){
      const file=options.body.get('file');if(!file||file.size>8*1024*1024)throw new AppError('Choose a file up to 8 MB.');
      const docs=await offlineRead('documents');if(docs.length>=200)throw new AppError('This demo supports 200 source documents.');
      const document={id:crypto.randomUUID(),filename:file.name,mime:file.type||'text/plain',size:file.size,created_at:new Date().toISOString(),file};await offlinePut('documents',document);const{file:ignored,...meta}=document;return offlineJson(meta,201);
    }
    const match=path.match(/^\/api\/documents\/([a-zA-Z0-9-]+)$/);
    if(match&&options.method==='DELETE'){
      if(record.state.orders.some(o=>o.confirmation?.sourceId===match[1]))throw new AppError('This document is attached to a reviewed confirmation. Replace that source before deleting it.');
      const db=await offlineDB;await new Promise((resolve,reject)=>{const tx=db.transaction('documents','readwrite');tx.objectStore('documents').delete(match[1]);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});return offlineJson({ok:true});
    }
    throw new AppError('This action requires the server application.',503);
  }catch(error){return offlineJson({error:error.message},error.status||400);}
};
document.addEventListener('click',async event=>{
  const link=event.target.closest('a[href]');if(!link)return;const href=link.getAttribute('href');
  if(href==='/api/export'){event.preventDefault();const record=await offlineRead('workspace','current');const blobURL=URL.createObjectURL(new Blob(['\uFEFF'+exportCSV(record.state)],{type:'text/csv'}));const a=document.createElement('a');a.href=blobURL;a.download='supplysignal_orders.csv';a.click();setTimeout(()=>URL.revokeObjectURL(blobURL),1000);}
  else if(href.startsWith('/api/documents/')){event.preventDefault();const doc=await offlineRead('documents',href.split('/').at(-1));if(!doc){alert('This source document is unavailable in the browser demo.');return;}const blobURL=URL.createObjectURL(doc.file);const a=document.createElement('a');a.href=blobURL;a.target='_blank';a.rel='noopener';a.click();setTimeout(()=>URL.revokeObjectURL(blobURL),60000);}
});
