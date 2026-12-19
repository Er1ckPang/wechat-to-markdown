const statusNames = { draft:'未启动归档', pending: '排队中', processing: '正在保存', completed: '已归档', partial: '已归档 · 有提示', invalid: '链接已失效', failed: '保存失败', needs_manual: '需要人工确认' };
function element(tag, text, className) { const e = document.createElement(tag); if (text) e.textContent = text; if (className) e.className = className; return e; }
Object.assign(statusNames,{handled:'手动已处理',linked:'已完成 · 已关联'});

function showAction(job, mode, api, refresh) {
  const dialog=element('dialog', '', 'record-dialog');
  const form=element('form'), title=element('h2', {resolve:'处理失败记录',delete:'删除记录',reopen:'撤销处理'}[mode]);
  title.id='record-action-heading';
  dialog.setAttribute('aria-labelledby',title.id);
  const intro=element('p',job.title || job.url,'job-meta'),error=element('p','','error-text');
  error.setAttribute('role','alert');
  const submit=element('button','确认','primary'),cancel=element('button','取消','quiet');
  submit.type='submit';cancel.type='button';cancel.onclick=()=>dialog.close();
  form.append(title,intro);
  let action=mode;
  const selection=element('select'), note=element('input');
  if(mode==='resolve'){
    const label=element('label','处理方式'), help=element('p','','note');
    label.append(selection);
    const reason=element('label','处理备注（可选）');
    note.maxLength=200; note.placeholder='例如 已在其他设备保存';
    reason.append(note);form.append(label,help,reason);
    selection.disabled=submit.disabled=true;
    selection.append(new Option('正在查找同链接的归档…',''));
    selection.onchange=()=>{
      action=selection.value?'link':'handle';
      submit.textContent=action==='link'?'确认关联':'标为手动已处理';
      help.textContent=action==='link'
        ? '使用所选归档，保留原记录。不复制文件，也不重复计入归档数。'
        : (selection.options.length===1?'没有可关联的归档。可先导入迁移 ZIP。':'')+'此操作只关闭提醒，不会生成文章文件或计为归档。';
    };
    api('/api/jobs/'+job.id+'/matches').then(({choices})=>{
      selection.replaceChildren();
      for(const item of choices)selection.append(new Option((item.title||'已有归档')+' · '+statusNames[item.status]+' · '+new Date(item.updated_at).toLocaleString('zh-CN'),item.id));
      selection.append(new Option('手动已处理（不关联文件）',''));
      selection.disabled=submit.disabled=false;selection.onchange();
    }).catch(e=>{error.textContent=e.message;selection.replaceChildren(new Option('查询失败，请重新打开',''));});
  }else{
    const remove=mode==='delete';
    form.append(element('p',remove?'仅删除这条管理记录，保留磁盘上的文章和图片。删除后无法在列表中撤销。':'将恢复之前的失败原因和状态。不会重新抓取文章或更改已有文件。'));
    submit.textContent=remove?'仅删除记录':'确认撤销';
    if(remove)submit.classList.add('remove-record');
  }
  const controls=element('div','','form-actions'); controls.append(cancel,submit);
  form.append(error,controls);dialog.append(form);document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  form.onsubmit=async event=>{
    event.preventDefault();if(submit.disabled)return;
    cancel.disabled=submit.disabled=true;dialog.oncancel=e=>e.preventDefault();
    try{
      await api('/api/jobs/'+job.id+'/'+action,{updated_at:job.updated_at,target:selection.value,note:note.value,confirm:action==='delete'});
      dialog.close();await refresh();
    }catch(e){error.textContent=e.message;}
    finally{cancel.disabled=submit.disabled=false;dialog.oncancel=null;}
  };
  dialog.showModal();cancel.focus();
}

export function renderJobs(jobs, { container, count, empty, nasMode = false, api, refresh, onError }) {
  const actionButton = (text, callback) => { const button = element('button', text); button.type = 'button'; button.onclick = async () => { button.disabled = true; try { await callback(); await refresh(); } catch (error) { onError(error.message); } finally { button.disabled = false; } }; return button; };
  count.textContent = jobs.length; container.replaceChildren();
  if (!jobs.length) { container.append(element('div', empty, 'empty')); return; }
  for (const job of jobs) {
    const card = element('article', '', 'job'); card.dataset.jobId = job.id;
    const header = element('div', '', 'job-header');
    header.append(element('h3', job.title || '文章 · ' + new URL(job.url).hostname + new URL(job.url).pathname));
    const stateClass = ['failed', 'needs_manual', 'invalid'].includes(job.status) ? 'error' : job.status === 'partial' ? 'warning' : ['pending', 'processing'].includes(job.status) ? 'waiting' : '';
    header.append(element('span', statusNames[job.status] || job.status, 'badge ' + stateClass)); card.append(header);
    const source = { manual: '手动保存', feishu: '飞书消息', 'message-test': '消息入口测试', 'user-example': '示例文章', 'browser-import':'普通浏览器导入' }[job.source] || job.source;
    card.append(element('div', `${new Date(job.created_at).toLocaleString('zh-CN')} · ${source}${job.metadata?.site_name ? ' · ' + job.metadata.site_name : ''}${job.metadata?.account ? ' · ' + job.metadata.account : ''}${job.metadata?.tool_version ? ' · v' + job.metadata.tool_version : job.metadata?.format_version ? ' · 旧版归档' : ''}`, 'job-meta'));
    if (job.category || job.tags?.length || job.metadata?.author) {
      const labels=element('div','','article-labels');
      if(job.metadata?.author && job.metadata.author!==job.metadata.account)labels.append(element('span',job.metadata.author));
      if(job.category)labels.append(element('span',job.category,'group-chip'));
      for(const tag of job.tags||[])labels.append(element('span','# '+tag));
      card.append(labels);
    }
    if (job.metadata?.assets?.length) card.append(element('p',job.metadata.assets.join('　｜　'),'asset-summary'));
    if (job.metadata?.migrations?.length) {
      const verification = nasMode ? '已找到迁移后的新文章；可在普通浏览器正常打开后导入。' : '已找到迁移后的新文章；可在普通浏览器正常打开后导入，或稍后完成采集浏览器验证。';
      const note = element('p', job.output_dir && ['completed','partial'].includes(job.status) ? job.metadata.browser_import ? '公众号已迁移，已从普通浏览器文件保存新文章。' : '公众号已迁移，已自动转至新链接保存。' : job.metadata.requires_verification ? verification : '公众号已迁移，已找到新链接；请查看当前保存提示。', 'migration-note');
      const link = element('a', '新文章 ↗'); link.href = job.metadata.resolved_url; link.target = '_blank'; link.rel = 'noopener'; note.append(' ', link); card.append(note);
    }
    if (job.status === 'processing') card.append(element('div', job.stage + '…', 'stage'));
    if (job.error) card.append(element('p', job.error, 'error-text'));
    const resolution=job.metadata?.resolution;
    if(resolution){
      const summary=element('p','','resolution-summary');
      if(job.status==='linked'){
        const archive=element('a','查看归档 · '+(resolution.title || '原文章'));
        archive.href='/records.html?id='+encodeURIComponent(resolution.target);
        summary.append(archive);
      }else summary.textContent='已关闭提醒，未生成归档。';
      if(resolution.note)summary.append(' · '+resolution.note);
      card.append(summary);
      if(resolution.error){
        const original=element('details');original.append(element('summary','原失败原因'),element('p',resolution.error));card.append(original);
      }
    }
    const actions = element('div', '', 'job-actions');
    if (job.output_dir) {
      if (job.metadata?.format_version >= 4) {
        const names = job.metadata.file_names || {};
        if(names.html){
          const repair = actionButton('修复配图与识别二维码', async () => {
            repair.textContent='正在检查本地 HTML…';
            try {
              const result=await api('/api/jobs/'+job.id+'/repair',{});
              const message=element('p', '已恢复 '+result.fixed+' 处配图，识别到 '+result.links+' 条文章链接。','asset-summary');
              if (!result.changed) message.textContent='本次没有可更新的配图或二维码。';
              card.append(message);
              if (result.changed && document.getElementById('filters')) {
                const note=document.getElementById('toast');
                if(note){note.textContent=message.textContent;note.hidden=false;note.className='';setTimeout(()=>{if(note.textContent===message.textContent)note.hidden=true;},5000);}
              }
            } finally {repair.textContent='修复配图与识别二维码';}
          });
          repair.title='只读取归档中的内嵌图片，保留手工改动，不会自动访问二维码。';
          actions.append(repair);
          const convert=element('a','生成长图');convert.href='/screenshots.html?job='+job.id;actions.append(convert);
        }
        for (const [name,text] of [[names.markdown,'MD 文件'],[names.html,'内嵌 HTML'],[names.metadata,'保存信息']]) {
          if(!name)continue;
          const a = element('a',text + ' ↗'); a.href = `/files/${job.id}/${encodeURIComponent(name)}`; a.target = '_blank'; a.rel = 'noopener';
          if (name === names.markdown) a.download = name;
          actions.append(a);
        }
        for (const [profile,label] of [['mobile','手机长图'],['desktop','电脑长图']]) {
          if(!names[profile])continue;
          const a = element('a',label + ' ↗'); a.href = `/view/${job.id}/${profile}`; a.target = '_blank'; a.rel = 'noopener'; actions.append(a);
        }
      } else {
      const files = [...(job.metadata?.markdown_viewer ? [[job.metadata.markdown_viewer, 'Markdown 阅读'], ['article.md', 'MD 文件']] : [['article.md', 'Markdown']]), ['original.html', '原格式 HTML'],
        ...(job.metadata?.image_gallery ? [[job.metadata.image_gallery, '原图列表']] : []),
        ...(job.metadata?.html_files?.includes('original-singlefile.html') ? [['original-singlefile.html', '单文件 HTML']] : []),
        ...(job.metadata?.screenshot_viewer ? [[job.metadata.screenshot_viewer, '清晰长截图']] : (job.metadata?.screenshots || ['original.png']).map((name, i, all) => [name, all.length > 1 ? `截图 ${i + 1}` : '长截图']))];
      for (const [name, text] of files) { const a = element('a', text + ' ↗'); a.href = `/files/${job.id}/${name}`; a.target = '_blank'; a.rel = 'noopener'; actions.append(a); }
      }
      if (!nasMode) actions.append(actionButton('打开文件夹', () => api(`/api/jobs/${job.id}/folder`, {})));
    }
    if(document.getElementById('filters')){
      const button=element('button','分类与标签');button.type='button';
      button.onclick=()=>{
        const d=document.getElementById('edit-labels');
        d.querySelector('h2').textContent=job.title||'分类与标签';
        const group=d.querySelector('[name=category]'),tags=d.querySelector('[name=tags]');
        group.value=job.category||'';tags.value=(job.tags||[]).join('，');
        d.querySelector('form').onsubmit=async event=>{
          event.preventDefault();
          try{await api('/api/jobs/'+job.id+'/labels',{category:group.value,tags:tags.value});d.close();await refresh();}
          catch(e){d.querySelector('p').textContent=e.message;}
        };
        d.querySelector('p').textContent='';d.querySelector('[type=button]').onclick=()=>d.close();d.showModal();
      };
      actions.append(button);
    }
    if (!nasMode && ['needs_manual','failed'].includes(job.status) && job.metadata?.requires_verification) {
      actions.append(actionButton('打开浏览器验证并继续保存', () => api(`/api/jobs/${job.id}/verify`, {})));
    }
    if (['needs_manual','failed'].includes(job.status)) {
      const imported = element('a','从普通浏览器导入'); imported.href = `/?importJob=${job.id}#browser-import`; actions.append(imported);
      if(nasMode && job.metadata?.requires_verification){
        const instructions=element('button','远程人工验证');instructions.type='button';
        instructions.onclick=()=>{
          const dialog=element('dialog','','record-dialog'), close=element('button','关闭','quiet');
          const command=element('input');command.readOnly=true;command.setAttribute('aria-label','电脑端验证指令');
          const loopback=location.hostname==='127.0.0.1';
          command.value='node scripts/browser-assist.mjs manual '+job.id+(loopback?'':' '+location.origin);
          command.onclick=()=>command.select();
          const browserImport=element('a','导入本次记录的网页文件 →');
          browserImport.href=imported.href;
          dialog.append(element('h2','在电脑上验证原文'),
            element('p','在电脑上打开原文，按微信提示完成验证。滚动加载配图，保存 MHTML 或 SingleFile 网页，再导入这条记录。'),browserImport,
            element('p',loopback?'保持管理隧道开启，在电脑桌面版的程序目录运行以下指令。':'在电脑桌面版的程序目录运行以下指令，核对地址并登录 wx2md。HTTP 仅限可信家庭内网或 VPN。'),command,
            element('p','核对标题后按回车检查。确认发送快照后，NAS 将处理原任务。请勿分享管理凭据。','note'),close);
          const guide=element('a','查看登录和验证步骤 ↗');guide.href='/nas-browser-guide.html';guide.target='_blank';guide.rel='noopener';dialog.insertBefore(guide,close);
          dialog.onclose=()=>dialog.remove();close.onclick=()=>dialog.close();document.body.append(dialog);dialog.showModal();
        };
        actions.append(instructions);
      }
    }
    if (!['pending','processing','linked','handled'].includes(job.status)) actions.append(actionButton(job.status==='draft'?'启动归档':'重新保存', () => api(`/api/jobs/${job.id}/retry`, {})));
    if(document.getElementById('filters') && !['pending','processing'].includes(job.status)){
      const add=(text,mode)=>{
        const b=element('button',text,mode==='delete'?'delete-record':'');
        b.type='button';b.onclick=()=>showAction(job,mode,api,refresh);actions.append(b);
      };
      if(['failed','invalid','needs_manual'].includes(job.status)) add('处理记录','resolve');
      if(['linked','handled'].includes(job.status)) add('撤销处理','reopen');
      add('删除记录','delete');
    }
    const sourceLink = element('a', '原文 ↗'); sourceLink.href = job.url; sourceLink.target = '_blank'; sourceLink.rel = 'noopener'; actions.append(sourceLink); card.append(actions);
    if (Array.isArray(job.metadata?.qr_links) && job.metadata.qr_links.length) {
      const qr = element('details','','qr-list');
      const urls = job.metadata.qr_links.filter(item=>typeof item?.url==='string' && /^https?:\/\//i.test(item.url)).slice(0,48);
      qr.append(element('summary','发现 '+urls.length+' 条二维码链接 · 选择后保存'));
      const inputs=[];
      for (const {url,image} of urls) {
        const row=element('label'), check=element('input'), link=element('a',url);
        check.type='checkbox';check.value=url;
        inputs.push(check);
        link.href=url;link.target='_blank';link.rel='noreferrer noopener';
        row.append(check,element('span','图 '+image),link);qr.append(row);
      }
      const result=element('p','仅保存勾选的链接，请先核对来源。','job-meta');
      const submit=actionButton('保存所选文章',async()=>{
        const picked=inputs.filter(input=>input.checked);
        if (!picked.length) { result.textContent='请先勾选文章。';return; }
        const {results}=await api('/api/jobs',{text:picked.map(input=>input.value).join('\n')});
        const reused=results.filter(row=>row.duplicate).length;
        result.textContent='已入队 '+(results.length-reused)+' 篇，复用 '+reused+' 篇。';
        picked.forEach(input=>{input.checked=false;});
      });
      qr.append(submit,result);card.append(qr);
    }
    if (job.metadata?.warnings?.length) {
      const details = element('details'); details.append(element('summary', `查看 ${job.metadata.warnings.length} 项保存提示`));
      const list = element('ul'); job.metadata.warnings.forEach(w => list.append(element('li', w))); details.append(list); card.append(details);
    }
    container.append(card);
  }
}
