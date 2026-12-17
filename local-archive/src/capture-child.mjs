import { executeCapture } from './run-capture.mjs';

process.once('disconnect',()=>process.exit(1));
process.once('message',async ({type,payload})=>{
  const progress=text=>process.send({kind:'stage',text});
  const slot=async fn=>{
    await new Promise(resolve=>{
      process.once('message',resolve);
      process.send({kind:'acquire'});
    });
    try {return await fn();}
    finally {process.send({kind:'release'});}
  };
  let reply;
  try {
    reply={kind:'result',value:await executeCapture(type,payload,progress,slot)};
  } catch(err) {
    const {name,message,details,retryAfterMs,stack}=err;
    reply={kind:'error',value:{name,message,details,retryAfterMs,stack}};
  }
  process.send(reply,err=>process.exit(err?1:0));
});
