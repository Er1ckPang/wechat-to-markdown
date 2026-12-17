// This gate belongs only to the NAS TCP listener. SSH uses its own Unix socket.
import { isIPv4 } from 'node:net';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const derive = promisify(scrypt);
const key = () => randomBytes(32).toString('hex');
const lifetime = 12 * 3600;
const cookie = 'wx2md_admin';
const digest = (password, salt) => derive(password, salt, 32, { N: 16384, r: 8, p: 5, maxmem: 32 * 1024 ** 2 });
const matches = (a,b) => {
  const first=Buffer.from(a), second=Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
};
function privateAddress(ip) {
  return isIPv4(ip) && (ip === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
}
function answer(res, status, value) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function redirect(res, to) {
  res.writeHead(303, { Location: to });
  res.end();
}
async function loginBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return {};
  const pieces = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 4096) return {};
    pieces.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(pieces).toString()) || {};} catch {return {};}
}

export async function createLanAccess({ dataDir, port, servePublic, handle, now = Date.now }) {
  const db = path.join(dataDir, 'admin-auth.json');
  const bootstrap = path.join(dataDir, 'admin-setup.txt');
  const sessions = new Map(), failures = new Map();
  let account, setup, verifying = false;
  try {
    account = JSON.parse(await readFile(db, 'utf8'));
    if (account?.v !== 1 || !/^[a-f0-9]{64}$/.test(account?.salt) || !/^[a-f0-9]{64}$/.test(account?.hash))
      throw new Error('管理密码文件损坏，请按指南重置。');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // Rotate unclaimed setup codes on restart. Never print one in container logs.
    setup = randomBytes(12).toString('hex');
    const temp=bootstrap+'.'+key()+'.tmp';
    await writeFile(temp,setup+'\n',{mode:0o600,flag:'wx'});
    await rename(temp,bootstrap);
  }
  if (account) await unlink(bootstrap).catch(err=>{ if(err.code!=='ENOENT')throw err; });

  async function save(password) {
    const salt = key();
    const next = { v:1, salt, hash:(await digest(password, salt)).toString('hex') };
    const temp = db+'.'+key()+'.tmp';
    await writeFile(temp, JSON.stringify(next), {flag:'wx',mode:0o600});
    await rename(temp, db);
    account = next;
    setup = null;
    sessions.clear();
    await unlink(bootstrap).catch(()=>{}); // invalid even if file cleanup fails
  }

  function setSession(res) {
    if (sessions.size >= 16) sessions.delete(sessions.keys().next().value);
    const id = key();
    sessions.set(id, { token:key(), expires:now()+lifetime*1000 });
    res.setHeader('Set-Cookie', cookie+'='+id+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+lifetime);
  }

  async function processRequest(req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const ip = req.socket.remoteAddress?.replace(/^::ffff:/,'');
    const host = req.headers.host || '';
    const [address] = host.split(':');
    const origin = 'http://'+host;
    const post = req.method === 'POST';
    // An fnOS link can originate at a different port. Permit only the landing
    // page, keeping API, files and form submissions same-origin.
    const landing = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' &&
      (req.url==='/' || req.url==='/login');
    if (!privateAddress(ip) || !privateAddress(address) || host !== address+':'+port ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (post && req.headers.origin !== origin) ||
        (!landing && ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) ||
        !/^\/(?![\\/])/.test(req.url)) {
      return answer(res,403,{error:'请在可信局域网使用 NAS 内网 IPv4 地址和正确的端口。'});
    }
    if (!post && req.method !== 'GET') return answer(res,405,{error:'不支持此请求。'});
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return answer(res,403,{error:'请求来源无效。'});
    const route = url.pathname;
    const id = (req.headers.cookie || '').split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1);
    for (const [sid,s] of sessions) if (s.expires <= now()) sessions.delete(sid);
    const session = sessions.get(id);
    if (!post && route === '/favicon.ico') {res.writeHead(204);return res.end();}
    if (!post && route === '/auth/status') return answer(res,200,{setup:!account, signedIn:!!session});
    if (!post && ['/style.css','/login.js','/login'].includes(route)) {
      if (route === '/login' && session && !url.searchParams.has('change')) return redirect(res,'/');
      return servePublic(res, route === '/login' ? 'login.html' : route.slice(1));
    }
    if (post && route === '/auth/logout') {
      sessions.delete(id);
      res.setHeader('Set-Cookie',cookie+'=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return answer(res,200,{ok:true});
    }
    if (post && ['/auth/setup','/auth/login','/auth/change'].includes(route)) {
      const change = route === '/auth/change';
      if (change && !session) return answer(res,401,{error:'请重新登录。'});
      if ((route === '/auth/setup') !== !account) return answer(res,409,{error:'管理密码状态已更新，请刷新页面。'});
      if (Number(req.headers['content-length'])>4096) return answer(res,413,{error:'请求过大。'});
      const data = await loginBody(req);
      // Recheck after reading the body. Another connection may have completed setup or logout.
      if (verifying || (route === '/auth/setup') !== !account || (change && (!sessions.has(id) || session.expires <= now())))
        return answer(res,409,{error:'登录状态已改变或正在校验，请稍后刷新。'});
      for (const [k,v] of failures) if (v.until <= now()) failures.delete(k);
      const tries=failures.get(ip) || { count:0, until:now()+60000 };
      if (tries.count >= 5 || (!failures.has(ip) && failures.size >= 256))
        return answer(res,429,{error:'尝试次数过多，请一分钟后再试。'});
      const pwd=data.password;
      if (typeof pwd !== 'string' || pwd.trim().length<12 || pwd.length>128)
        return answer(res,400,{error:'管理密码需要 12 至 128 个字符。'});
      verifying = true;
      try {
        const valid = account
          ? matches((await digest(change ? String(data.current || '') : pwd,account.salt)).toString('hex'),account.hash)
          : matches(String(data.code || '').trim(),setup);
        if (!valid) {
          tries.count++; failures.set(ip,tries);
          return answer(res,401,{error:account?'管理密码不正确。':'设置码不正确，请检查 data/admin-setup.txt。'});
        }
        if (change && !sessions.has(id)) return answer(res,401,{error:'请重新登录。'});
        if (!account || change) await save(pwd);
        failures.delete(ip);
        setSession(res);
        return answer(res,200,{ok:true});
      } finally { verifying=false; }
    }
    if (!session) {
      if (!post && (route==='/' || /^\/[\w-]+\.html$/.test(route))) return redirect(res,'/login');
      return answer(res,401,{error:'请先登录 NAS 管理页。'});
    }
    return handle(req,res,session.token);
  }
  return (req,res) => processRequest(req,res).catch(()=>{
    if (res.headersSent) res.destroy();
    else answer(res,500,{error:'管理请求失败，请检查部署目录权限。'});
  });
}
