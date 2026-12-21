export async function request(url, options) {
  const result=await fetch(url,options);
  if (result.status===401) location.replace('/login');
  return result;
}
export async function startSession() {
  const response=await request('/api/session');
  if (!response.ok) throw Error('页面连接失效，请重新登录。');
  const {token,lan,nasMode}=await response.json();
  if (lan) {
    document.querySelector('.brand small').textContent=nasMode?'wx2md NAS':'wx2md 局域网';
    const area=document.querySelector('.header-actions');
    const exit=document.createElement('button');
    exit.className='quiet logout';
    exit.textContent='退出登录';
    exit.onclick=async ()=>{
      exit.disabled=true;
      try {
        const r=await fetch('/auth/logout',{method:'POST'});
        if (!r.ok) throw Error();
        location.replace('/login');
      } catch {
        exit.textContent='退出失败，重试';
        exit.disabled=false;
      }
    };
    area.append(exit);
    if (document.getElementById('settings-form')) {
      const link=document.createElement('a');
      link.href='/login?change';
      link.textContent='修改管理密码';
      document.querySelector('#settings-form .form-actions').append(link);
    }
    window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
  }
  return token;
}
