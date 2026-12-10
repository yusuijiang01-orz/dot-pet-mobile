const $ = id => document.getElementById(id);
let snapshot;
let filter = 'all';
let showTemplates = false;
let toastTimer;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(message) { const el=$('toast'); el.textContent=message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2600); }
const portList = config => config.origins?.length ? config.origins.map(v => { try { const u=new URL(v); return u.port || (u.protocol==='https:'?'443':'80'); } catch { return ''; } }).filter(Boolean).join(', ') : '未读取到 service';
function drawTunnels() {
  const items=(snapshot?.configs||[]).filter(c=>(showTemplates||!c.isTemplate)&&(filter==='all'||(filter==='running'?c.running:!c.running)));
  $('tunnels').innerHTML=items.length?items.map(c=>`<article class="tunnel"><div class="tunnel-top"><div class="name">${esc(c.name)}</div><span class="badge ${c.isTemplate?'off':c.running?'':'off'}"><i></i>${c.isTemplate?'示例模板':c.running?'运行中':'已停止'}</span></div><div class="id">${esc(c.tunnelId||'未识别 Tunnel ID')} ${c.pids?.length?`· PID ${esc(c.pids.join(', '))}`:''}</div>${c.routes?.length?c.routes.map(r=>`<div class="route"><label>域名 → 服务</label><span><span class="domains">${esc(r.hostname||'默认规则')}</span> → ${esc(r.service||'未指定 service')}</span></div>`).join(''):`<div class="route"><label>公开域名</label><span class="domains">${c.hosts?.length?c.hosts.map(esc).join('<br>'):'—'}</span></div><div class="route"><label>本机转发</label><span>${c.origins?.length?c.origins.map(esc).join('<br>'):'未读取到 service'} <span class="muted"> · 端口 ${esc(portList(c))}</span></span></div>`}<div class="route"><label>配置位置</label><span>${esc(c.path)}</span></div><div class="card-actions"><button class="action ${c.running?'danger':'primary'}" data-action="${c.running?'stop':'start'}" data-path="${esc(c.path)}" ${c.isTemplate?'disabled':''}>${c.isTemplate?'示例配置':c.running?'停止隧道':'启动隧道'}</button><button class="action" data-open="${esc(c.path)}">打开配置位置</button>${c.tasks?.map(t=>`<button class="action" data-task="${esc(t.Name)}" data-task-action="${t.State==='Running'?'Stop-ScheduledTask':'Start-ScheduledTask'}">${t.State==='Running'?'停止后台任务':'启动后台任务'}</button>`).join('')||''}</div>${c.issues?.length?`<div class="warning">${c.issues.map(esc).join(' · ')}</div>`:''}</article>`).join(''):'<div class="empty">当前筛选下没有 Tunnel 配置</div>';
}
function draw() {
  $('count-config').textContent=snapshot.configs.filter(c=>!c.isTemplate).length;
  $('count-running').textContent=snapshot.configs.filter(c=>c.running).length;
  $('count-tasks').textContent=snapshot.tasks.length;
  $('count-ports').textContent=new Set(snapshot.listeners.map(x=>x.Port)).size;
  $('scan-time').textContent=`最后扫描 ${new Date(snapshot.checkedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}`;
  $('exe-path').textContent=`cloudflared ${snapshot.exeExists?'已找到':'未找到'} · ${snapshot.cloudflaredExe}`;
  $('manager-path').textContent=`管理器位置：${snapshot.managerPath}`;
  $('exe-status').classList.toggle('bad',!snapshot.exeExists);
  $('scan-roots').textContent=`扫描目录：${snapshot.scannedRoots.join(' · ')}`;
  $('listener-total').textContent=snapshot.listeners.length;
  $('listeners').innerHTML=snapshot.listeners.length?snapshot.listeners.map(l=>`<div class="listener"><span class="port">:${esc(l.Port)}</span><div><div class="process">${esc(l.Process||'进程未知')} · PID ${esc(l.Pid)}</div><div class="proc-path">${esc(l.Path||l.Address)}</div></div><span class="task-state">${esc(l.Address)}</span></div>`).join(''):'<div class="empty">没有发现 TCP 监听端口</div>';
  $('task-total').textContent=snapshot.tasks.length;
  $('tasks').innerHTML=snapshot.tasks.length?snapshot.tasks.map(t=>`<div class="task"><div><div class="task-name">${esc(t.Name)}</div><div class="task-meta">${esc(t.Path)} · 上次运行 ${esc(t.LastRun||'未知')} · 结果 ${esc(t.LastResult??'—')}</div><div class="task-meta">${esc(t.Action||'')}</div></div><div><span class="task-state ${t.State==='Running'?'':'stopped'}">${esc(t.State)}</span><div class="task-buttons"><button class="action" data-task="${esc(t.Name)}" data-task-action="Start-ScheduledTask">启动</button><button class="action" data-task="${esc(t.Name)}" data-task-action="Stop-ScheduledTask">停止</button><button class="action" data-task="${esc(t.Name)}" data-task-action="Enable-ScheduledTask">启用</button><button class="action" data-task="${esc(t.Name)}" data-task-action="Disable-ScheduledTask">禁用</button></div></div></div>`).join(''):'<div class="empty">没有发现 Cloudflare / Tunnel 计划任务</div>';
  $('process-total').textContent=snapshot.unmatched.length;
  $('unmatched').innerHTML=snapshot.unmatched.length?snapshot.unmatched.map(p=>`<div class="unmatched-item"><span class="port">PID ${esc(p.pid)}</span><div><div class="process">${esc(p.name)} · ${esc(p.exe)}</div><div class="command">${esc(p.command)}</div></div><button class="action danger" data-stop-process="${esc(p.pid)}">停止进程</button></div>`).join(''):'<div class="empty">所有发现的 Tunnel 进程都已关联到配置</div>';
  drawTunnels();
}
async function refresh() { $('tunnels').innerHTML='<div class="loading">正在检查本机配置与后台进程…</div>'; try { snapshot=await window.tunnelManager.inventory(); if(snapshot.error) throw new Error(snapshot.error); draw(); if(snapshot.warnings?.length) toast('扫描完成：受权限和目录范围限制，结果可能不完整'); } catch(e) { $('tunnels').innerHTML=`<div class="empty">扫描失败：${esc(e.message)}</div>`; } }
$('refresh').addEventListener('click',refresh);
document.querySelectorAll('.filter').forEach(btn=>btn.addEventListener('click',()=>{filter=btn.dataset.filter;document.querySelectorAll('.filter').forEach(b=>b.classList.toggle('active',b===btn));drawTunnels()}));
$('template-toggle').addEventListener('click',()=>{showTemplates=!showTemplates;$('template-toggle').textContent=showTemplates?'隐藏示例':'显示示例';drawTunnels()});
document.addEventListener('click',async event=>{const b=event.target.closest('button');if(!b)return;try{b.disabled=true;if(b.dataset.action){await window.tunnelManager[b.dataset.action](b.dataset.path);toast(b.dataset.action==='start'?'已发送启动命令':'停止命令已发送');setTimeout(refresh,800)}else if(b.dataset.open){await window.tunnelManager.openPath(b.dataset.open)}else if(b.dataset.task){await window.tunnelManager.taskAction(b.dataset.task,b.dataset.taskAction);toast(`后台任务已执行：${b.dataset.task}`);setTimeout(refresh,500)}else if(b.dataset.stopProcess){await window.tunnelManager.stopProcess(Number(b.dataset.stopProcess));toast(`已停止 cloudflared PID ${b.dataset.stopProcess}`);setTimeout(refresh,600)}}catch(e){toast(`操作失败：${e.message}`)}finally{b.disabled=false}});
refresh();
window.tunnelManager.onRefresh(refresh);
