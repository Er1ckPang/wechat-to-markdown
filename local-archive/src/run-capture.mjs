import { fork } from 'node:child_process';
import path from 'node:path';
import { InvalidArticleError, NeedsManualError } from './link-state.mjs';

// A NAS capture owns its Playwright driver and large binary buffers. The parent
// retains the queue, Feishu connection and the one-at-a-time screenshot lock.
export async function executeCapture(type, payload, progress, slot) {
  if (type === 'repair') {
    const {repairArchive}=await import('./repair.mjs');
    const {Store}=await import('./store.mjs');
    const store=new Store(path.join(payload.dataDir,'jobs.sqlite'),{attach:true});
    try {return await repairArchive(store,payload.id,payload);}
    finally {store.close();}
  }
  if (type === 'convert') {
    const {convert} = await import('./convert.mjs');
    return convert({...payload, progress, slot});
  }
  const {archiveArticle} = await import('./archive.mjs');
  return archiveArticle(payload.job, payload.config, progress, {withCaptureSlot:slot});
}

export function runCapture(type, payload, progress, slot) {
  if (!payload.config.nasMode) return executeCapture(type, payload, progress, slot);
  const {feishu, ...config} = payload.config;
  return new Promise((resolve,reject) => {
    const child = fork(new URL('./capture-child.mjs',import.meta.url), [], {
      execArgv:['--no-warnings'], windowsHide:true, serialization:'advanced',
      stdio:['ignore','ignore','ignore','ipc']
    });
    let release, done=false, completed, error;
    const fail = err => {
      if (done) return;
      error=err;
      child.kill();
    };
    const send = message => {
      if (!done && child.connected) child.send(message, err=>{if(err)fail(err);});
    };
    function finish() {
      if (done) return;
      done=true;
      release?.();
      if (error) reject(error);
      else if (completed) resolve(completed);
      else reject(new Error('采集进程提前退出，请检查 NAS 可用内存及容器日志。'));
    }
    child.on('error',err=>{error=err; if (!child.pid) finish();});
    child.once('close',finish);
    child.on('message', message => {
      if (done) return;
      try {
        if (message.kind === 'stage') progress(message.text);
        if (message.kind === 'acquire') {
          slot(async () => {
            if (done || completed || error) return;
            await new Promise(unlock=>{release=unlock;send({kind:'granted'});});
          }).catch(fail);
        }
        if (message.kind === 'release') {release?.();release=null;}
        if (message.kind === 'result') completed=message.value;
        if (message.kind === 'error') {
          const e=message.value;
          const Failure=e.name==='InvalidArticleError'?InvalidArticleError:e.name==='NeedsManualError'?NeedsManualError:Error;
          error=Object.assign(new Failure(e.message),e);
        }
      } catch (err) {fail(err);}
    });
    send({kind:'start', type, payload:{...payload,config}});
  });
}
