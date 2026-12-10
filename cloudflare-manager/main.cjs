const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage } = require('electron');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');

const execFileAsync = promisify(execFile);
const cloudflaredExe = (() => {
  const found = process.env.PATH?.split(path.delimiter).map(p => path.join(p, 'cloudflared.exe')).find(p => require('node:fs').existsSync(p));
  return found || 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
})();
const appRoot = path.resolve(__dirname, '..');
const userTunnelRoot = path.join(process.env.USERPROFILE || '', '.cloudflared');
const scanRoots = [...new Set([
  userTunnelRoot, appRoot, path.join(process.env.USERPROFILE || '', 'Documents'),
  'C:\\ProgramData', 'C:\\Program Files', 'C:\\Program Files (x86)', 'D:\\App', 'D:\\vpn'
].filter(Boolean))];
let mainWindow;
let tray;
let quitting = false;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
else app.on('second-instance', () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } });

function ps(script, args = []) {
  const utf8 = '$u=New-Object System.Text.UTF8Encoding($false); [Console]::OutputEncoding=$u; $OutputEncoding=$u; ';
  return execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', utf8 + script, ...args], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 20000 });
}

async function walk(root, out, depth = 0) {
  if (depth > 9 || out.length > 10000) return;
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (/node_modules|\.git|WindowsApps|System Volume Information|\$Recycle\.Bin|OllamaModels/i.test(full)) continue;
      await walk(full, out, depth + 1);
    } else if (/\.(yml|yaml)$/i.test(entry.name)) out.push(full);
  }
}

function parseConfig(file, content) {
  const tunnel = content.match(/^\s*tunnel\s*:\s*['"]?([^\s'"#]+)['"]?/mi)?.[1] || '';
  const hosts = [...content.matchAll(/^\s*-?\s*hostname\s*:\s*['"]?([^\s'"#]+)['"]?/gmi)].map(m => m[1]);
  const origins = [...content.matchAll(/^\s*service\s*:\s*['"]?(https?:\/\/[^\s'"#]+)['"]?/gmi)].map(m => m[1]);
  const routes = [];
  let insideIngress = false;
  let route = null;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*ingress\s*:/i.test(line)) { insideIngress = true; route = null; continue; }
    if (insideIngress && line.trim() && !/^\s/.test(line)) { insideIngress = false; route = null; }
    if (!insideIngress) continue;
    const item = line.match(/^\s*-\s*(hostname|service)\s*:\s*['"]?([^\s'"#]+)['"]?/i);
    if (item) { route = {}; routes.push(route); route[item[1].toLowerCase()] = item[2]; continue; }
    const field = line.match(/^\s+(hostname|service)\s*:\s*['"]?([^\s'"#]+)['"]?/i);
    if (field && route) route[field[1].toLowerCase()] = field[2];
  }
  const ids = [tunnel, path.basename(file, path.extname(file))].filter(Boolean);
  const portSet = new Set(origins.map(v => { try { return new URL(v).port || (v.startsWith('https:') ? '443' : '80'); } catch { return ''; } }).filter(Boolean));
  const isTemplate = /(?:REPLACE|YOUR_|PLACEHOLDER|<.*>)/i.test(tunnel) || /\.example\.ya?ml$/i.test(file);
  return { id: `cfg:${file.toLowerCase()}`, name: path.basename(file), path: file, tunnelId: tunnel, hosts, origins, routes: routes.filter(r => r.hostname || r.service), ports: [...portSet], running: false, pids: [], tasks: [], isTemplate, issues: isTemplate ? ['示例模板含占位符，不能启动'] : [], matchKeys: ids };
}
function redact(value) {
  return String(value || '').replace(/(--token|--credentials-contents|--api-token|--origincert)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1 [已隐藏]');
}

async function inventory() {
  const files = new Set();
  // Walk each root into one shared result list; inaccessible directories are skipped.
  const found = [];
  await Promise.all(scanRoots.map(root => walk(root, found)));
  for (const file of found) files.add(file);
  try {
    const { stdout } = await ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq 'cloudflared.exe' } | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Depth 3 -Compress");
    const processes = stdout.trim() ? [].concat(JSON.parse(stdout)) : [];
    const configFiles = [...files];
    for (const proc of processes) {
      const cmd = proc.CommandLine || '';
      const configMatch = cmd.match(/--config\s+(?:"([^"]+\.ya?ml)"|'([^']+\.ya?ml)'|(\S+\.ya?ml))/i);
      const configArg = configMatch?.[1] || configMatch?.[2] || configMatch?.[3];
      if (configArg && !configFiles.some(f => f.toLowerCase() === configArg.toLowerCase())) configFiles.push(configArg);
    }
    const configs = [];
    for (const file of configFiles) {
      try {
        const content = await readFile(file, 'utf8');
        if (/^\s*(?:tunnel|ingress)\s*:/mi.test(content) && /^\s*service\s*:/mi.test(content)) configs.push(parseConfig(file, content));
      } catch {}
    }
    const taskScript = "Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { ($_.Actions.Execute -join ' ') -match 'cloudflared|tunnel' -or ($_.Actions.Arguments -join ' ') -match 'cloudflared|tunnel' -or $_.TaskName -match 'Tunnel|Cloudflare' } | ForEach-Object { $i=Get-ScheduledTaskInfo -TaskName $_.TaskName -TaskPath $_.TaskPath -ErrorAction SilentlyContinue; [pscustomobject]@{Name=$_.TaskName;Path=$_.TaskPath;State=[string]$_.State;LastRun=if($i){$i.LastRunTime.ToString('yyyy-MM-dd HH:mm:ss')}else{''};LastResult=if($i){$i.LastTaskResult}else{$null};Action=($_.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' ' } } | ConvertTo-Json -Depth 4 -Compress";
    let tasks = [];
    try { const { stdout } = await ps(taskScript); tasks = stdout.trim() ? [].concat(JSON.parse(stdout)) : []; } catch {}
    for (const config of configs) {
      for (const proc of processes) {
        const cmd = proc.CommandLine || '';
        const sameConfig = cmd.toLowerCase().includes(config.path.toLowerCase()) || (!/--config/i.test(cmd) && config.path.toLowerCase() === path.join(userTunnelRoot, 'config.yml').toLowerCase());
        const sameId = config.tunnelId && cmd.toLowerCase().includes(config.tunnelId.toLowerCase());
        if (sameConfig || sameId) { config.running = true; config.pids.push(Number(proc.ProcessId)); }
      }
      config.tasks = tasks.filter(t => (t.Action || '').toLowerCase().includes(config.path.toLowerCase()) || (config.tunnelId && (t.Action || '').toLowerCase().includes(config.tunnelId.toLowerCase())));
      if (!config.tunnelId) config.issues.push('配置里未找到 Tunnel ID');
      if (!config.hosts.length) config.issues.push('配置里未找到 hostname');
    }
    const knownPids = new Set(configs.flatMap(c => c.pids));
    const unmatched = processes.filter(p => !knownPids.has(Number(p.ProcessId))).map(p => ({ pid: Number(p.ProcessId), exe: p.ExecutablePath || cloudflaredExe, command: redact(p.CommandLine), name: '未匹配到配置的 Tunnel 进程' }));
    const listenersScript = "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $_.OwningProcess) -ErrorAction SilentlyContinue; [pscustomobject]@{Address=$_.LocalAddress;Port=$_.LocalPort;Pid=$_.OwningProcess;Process=if($p){$p.Name}else{''};Path=if($p){$p.ExecutablePath}else{''}} } | Sort-Object Port,Pid -Unique | ConvertTo-Json -Depth 3 -Compress";
    let listeners = [];
    try { const { stdout } = await ps(listenersScript); listeners = stdout.trim() ? [].concat(JSON.parse(stdout)) : []; } catch {}
    const exeExists = require('node:fs').existsSync(cloudflaredExe);
    return { scannedRoots: scanRoots, checkedAt: new Date().toISOString(), managerPath: __dirname, cloudflaredExe, exeExists, configs, processes: processes.map(p => ({ pid: Number(p.ProcessId), exe: p.ExecutablePath || cloudflaredExe, command: redact(p.CommandLine) })), unmatched, tasks: tasks.map(t => ({ ...t, Action: redact(t.Action) })), listeners, warnings: ['配置文件扫描涵盖用户 .cloudflared、当前工作区、用户文档、ProgramData、Program Files、D:\\App 和 D:\\vpn；受权限限制或其他目录中的未运行配置可能不会列出。'] };
  } catch (error) {
    return { scannedRoots: scanRoots, checkedAt: new Date().toISOString(), cloudflaredExe, exeExists: require('node:fs').existsSync(cloudflaredExe), configs: [], processes: [], unmatched: [], tasks: [], listeners: [], error: error.message };
  }
}

ipcMain.handle('inventory', inventory);
ipcMain.handle('open-path', async (_event, target) => {
  const full = path.resolve(String(target));
  const allowed = scanRoots.some(root => { const rel = path.relative(root, full); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); });
  if (typeof target !== 'string' || (!allowed && full.toLowerCase() !== cloudflaredExe.toLowerCase())) throw new Error('不允许打开这个路径');
  return shell.openPath(target);
});
ipcMain.handle('tunnel-start', async (_event, configPath) => {
  const full = path.resolve(String(configPath));
  if (!scanRoots.some(root => { const rel = path.relative(root, full); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); })) throw new Error('配置路径超出扫描范围');
  const match = (await inventory()).configs.find(c => c.path.toLowerCase() === full.toLowerCase());
  if (!match?.tunnelId || match.isTemplate || /(?:REPLACE|YOUR_|PLACEHOLDER|<.*>)/i.test(match.tunnelId)) throw new Error('这是示例模板，不含真实 Tunnel ID，不能启动');
  if (match.running) return { ok: true, alreadyRunning: true };
  const child = spawn(cloudflaredExe, ['tunnel', '--config', full, 'run', match.tunnelId], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', () => resolve({ ok: true, pid: child.pid })); });
});
ipcMain.handle('tunnel-stop', async (_event, configPath) => {
  const full = path.resolve(String(configPath));
  const data = await inventory();
  const match = data.configs.find(c => c.path.toLowerCase() === full.toLowerCase());
  if (!match) throw new Error('配置未找到');
  for (const pid of match.pids) {
    const proc = data.processes.find(p => p.pid === pid);
    if (!proc || !String(proc.exe).toLowerCase().includes('cloudflared.exe')) continue;
    await ps(`Stop-Process -Id ${Number(pid)} -Force -ErrorAction Stop`);
  }
  return { ok: true, stopped: match.pids.length };
});
ipcMain.handle('task-action', async (_event, taskName, action) => {
  const valid = ['Start-ScheduledTask', 'Stop-ScheduledTask', 'Enable-ScheduledTask', 'Disable-ScheduledTask'];
  if (!valid.includes(action)) throw new Error('不支持的任务操作');
  const safeTaskName = Buffer.from(String(taskName), 'utf16le').toString('base64');
  const result = await ps(`$n=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${safeTaskName}')); ${action} -TaskName $n -ErrorAction Stop`);
  return { ok: true, output: result.stdout };
});
ipcMain.handle('process-stop', async (_event, pid) => {
  const record = (await inventory()).unmatched.find(p => p.pid === Number(pid));
  if (!record || !String(record.exe).toLowerCase().endsWith('cloudflared.exe')) throw new Error('进程未找到或不是 cloudflared');
  await ps(`Stop-Process -Id ${Number(pid)} -Force -ErrorAction Stop`);
  return { ok: true };
});

function createWindow() {
  mainWindow = new BrowserWindow({ width: 1240, height: 850, minWidth: 900, minHeight: 620, show: false, backgroundColor: '#0b1119', title: 'Cloudflare Tunnel 管理器', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}
function showWindow() { if (!mainWindow || mainWindow.isDestroyed()) createWindow(); mainWindow.show(); mainWindow.focus(); }
if (hasSingleInstanceLock) app.whenReady().then(() => {
  tray = new Tray(nativeImage.createFromPath(path.join(appRoot, 'assets', 'dot-pet.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('Cloudflare Tunnel 管理器');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Tunnel 管理面板', click: showWindow },
    { label: '重新扫描', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('refresh-inventory'); else showWindow(); } },
    { type: 'separator' },
    { label: '退出管理器', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showWindow);
  createWindow();
  app.on('activate', showWindow);
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {});
