const get=id=>document.getElementById(id);
const form=get('access');
const fields=form.elements;
function error(text) {
  get('problem').hidden=false;
  get('problem').textContent=text;
}
try {
  const response=await fetch('/auth/status',{cache:'no-store'});
  const status=await response.json();
  if (!response.ok) throw Error(status.error);
  const change=status.signedIn && new URLSearchParams(location.search).has('change');
  const setup=status.setup;
  const edit=setup || change;
  const action=setup?'setup':change?'change':'login';
  get('title').textContent=setup?'首次设置管理密码':change?'修改管理密码':'登录归档管理';
  get('intro').textContent=setup?'在飞牛文件管理中打开项目目录下的 data/admin-setup.txt，复制设置码。请设置 12 至 128 位独立密码。':
    change?'新密码至少 12 位。保存后，其他设备需要重新登录。':'输入为这台 NAS 设置的归档管理密码。';
  get('setup').hidden=!(fields.code.required=setup);
  get('current').hidden=!(fields.current.required=change);
  get('confirm').hidden=!(fields.confirm.required=edit);
  get('back').hidden=!change;
  if (edit) {
    get('prompt').textContent='新管理密码';
    fields.password.autocomplete='new-password';
  }
  const label=setup?'设置密码并进入':change?'保存新密码':'登录';
  get('submit').textContent=label;
  form.hidden=false;
  get('reveal').onchange=()=>{
    for (const input of [fields.current,fields.password,fields.confirm])
      input.type=get('reveal').checked?'text':'password';
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if (edit && fields.password.value!==fields.confirm.value) return error('两次输入的新密码不一致。');
    get('problem').hidden=true;
    get('submit').disabled=true;
    get('submit').textContent='正在验证…';
    try {
      const result=await fetch('/auth/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({code:fields.code.value,current:fields.current.value,password:fields.password.value})});
      if(!result.ok)throw Error((await result.json()).error);
      form.reset();
      location.replace('/');
    } catch(e) {
      error(e.message || '无法连接 NAS。');
      get('submit').disabled=false;
      get('submit').textContent=label;
    }
  };
} catch(e) {
  get('title').textContent='连接失败';
  error(e.message+' 请刷新页面。');
}
