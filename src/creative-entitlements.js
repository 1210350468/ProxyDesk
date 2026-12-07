import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { studioNewPage, studioClosePage } from './studio-provider.js';

const exec = promisify(execFile);
const adbOptions = { windowsHide: true, timeout: 12000, encoding: 'utf8' };
const services = {
  flow: { host: 'flow.google.com', url:'https://flow.google.com/', credit: /^([\d,]+(?:\.\d+)?) Google Flow credits$/i, menu: 'Google Account:', prefix: true },
  music: { host: 'www.flowmusic.app', url:'https://www.flowmusic.app/library/my-songs', credit: /^([\d,]+(?:\.\d+)?) credits$/i, menu: 'Settings menu' },
  genie: { host: 'labs.google', url:'https://labs.google/fx/projectgenie', path: '/fx/projectgenie' }
};

export function connectTab(tab, port) {
  const target = new URL(tab.webSocketDebuggerUrl);
  if (target.protocol !== 'ws:' || !['localhost', '127.0.0.1'].includes(target.hostname) || Number(target.port) !== port || !target.pathname.startsWith('/devtools/page/')) {
    throw new Error('浏览器调试地址无效');
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}${target.pathname}`);
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('浏览器连接超时')); }, 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('浏览器连接失败')); }, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const rejectPending = () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('浏览器连接已关闭')); }
    pending.clear();
  };
  socket.addEventListener('close', rejectPending);
  socket.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    const entry = pending.get(reply.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(reply.id);
    if (reply.error) entry.reject(new Error(reply.error.message));
    else entry.resolve(reply.result);
  });
  const call = async (method, params) => {
    await opened;
    if (socket.readyState !== WebSocket.OPEN) throw new Error('浏览器连接已关闭');
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('读取网页超时')); }, 5000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
  return {
    call,
    async evaluate(expression) {
      const reply = await call('Runtime.evaluate', { expression, returnByValue: true });
      if (reply.exceptionDetails) throw new Error('读取网页元素失败');
      return reply.result.value;
    },
    async click(x, y) {
      await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    },
    close() { socket.close(); }
  };
}

const linesExpression = `document.body?.innerText.split('\\n').map(s=>s.trim()).filter(s=>/^(?:[\\d,]+(?:\\.\\d+)? (?:Google Flow )?credits|Resets .+|ULTRA|MEMBER|Browse-only mode.*|Sign in with Google|Privacy Notice)$/i.test(s)) || []`;

async function queryService(name, spec, tabs, port) {
  const tab = tabs.find(t => {
    if (t.type !== 'page' || !t.url) return false;
    const url = new URL(t.url);
    return t.type === 'page' && url.protocol === 'https:' && url.hostname === spec.host && (!spec.path || url.pathname === spec.path);
  });
  if (!tab) throw new Error('请先在 MuMu 中打开该服务，再刷新额度');
  const cdp = connectTab(tab, port);
  try {
    let lines = await cdp.evaluate(linesExpression);
    if (name === 'genie') {
      if (!lines.includes('ULTRA') || lines.includes('Privacy Notice')) throw new Error('请完成 Project Genie 登录或首次使用确认');
      return { membership: 'ULTRA', checkedAt: new Date().toISOString() };
    }
    let match = lines.map(line => line.match(spec.credit)).find(Boolean);
    if (!match) {
      // 通过页面实际账户菜单读取公开显示的额度，不读取浏览器凭据。
      const menu = await cdp.evaluate(`Array.from(document.querySelectorAll('[aria-label]')).filter(e=>{const v=e.getAttribute('aria-label');return ${spec.prefix ? `v.startsWith(${JSON.stringify(spec.menu)})` : `v===${JSON.stringify(spec.menu)}`}}).map(e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}}).find(r=>r.w>0&&r.h>0&&r.x>=0&&r.y>=0&&r.x<innerWidth&&r.y<innerHeight)`);
      if (!menu) throw new Error('页面尚未显示账户菜单，请确认已登录');
      await cdp.click(menu.x, menu.y);
      for (let attempt = 0; attempt < 5; attempt++) {
        await delay(200);
        lines = await cdp.evaluate(linesExpression);
        match = lines.map(line => line.match(spec.credit)).find(Boolean);
        if (match) break;
      }
    }
    if (!match) throw new Error('账户菜单未显示可读取的积分余额');
    const identity = await cdp.evaluate(name === 'flow'
      ? `Array.from(document.querySelectorAll('[aria-label]')).find(e=>e.getAttribute('aria-label').startsWith('Google Account:'))?.getAttribute('aria-label') || ''`
      : `Array.from(document.querySelectorAll('[aria-label]')).find(e=>e.getAttribute('aria-label')==='Settings menu')?.innerText.split('\\n')[0] || ''`);
    return { balance: Number(match[1].replaceAll(',', '')), membership: lines.find(line => /^(ULTRA|MEMBER)$/.test(line)) || null, identity, reset: lines.find(line => line.startsWith('Resets ')) || null, checkedAt: new Date().toISOString() };
  } finally { cdp.close(); }
}

export async function withCreativeBrowser(handler) {
  const serial = process.env.PROXYDESK_MUMU_SERIAL || '127.0.0.1:7555';
  await exec('adb', ['connect', serial], adbOptions);
  const { stdout } = await exec('adb', ['-s', serial, 'forward', 'tcp:0', 'localabstract:chrome_devtools_remote'], adbOptions);
  const port = Number(stdout.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无法建立 MuMu 浏览器连接');
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('无法读取 MuMu 浏览器页面');
    const tabs = await response.json();
    return await handler(tabs, port);
  } finally {
    await exec('adb', ['-s', serial, 'forward', '--remove', `tcp:${port}`], adbOptions);
  }
}

export async function getMumuCreativeBalances() {
  return withCreativeBrowser(async (tabs, port) => {
    const results = await Promise.allSettled(Object.entries(services).map(([name, spec]) => queryService(name, spec, tabs, port)));
    return Object.fromEntries(Object.keys(services).map((name, i) => [name, results[i].status === 'fulfilled' ? results[i].value : { error: results[i].reason.message }]));
  });
}

async function queryNativeService(name,spec) {
  const {tab,port}=await studioNewPage(spec.url);
  const cdp=connectTab(tab,port);
  try {
    let lines=[];
    let menu;
    const menuExpression = `Array.from(document.querySelectorAll('[aria-label]')).find(e=>{const v=e.getAttribute('aria-label');return ${spec.prefix ? `v.startsWith(${JSON.stringify(spec.menu)})` : `v===${JSON.stringify(spec.menu)}`}})`;
    for(let attempt=0;attempt<48;attempt++) {
      const location=await cdp.evaluate('({host:location.hostname,path:location.pathname})');
      if(location.host===spec.host&&(!spec.path||location.path===spec.path)){
        lines=await cdp.evaluate(linesExpression);
        if(name==='genie') {
          if(lines.includes('Privacy Notice')) return {error:'请打开 Project Genie 完成首次使用确认',source:'native-chrome'};
          if(lines.includes('ULTRA')&&!lines.some(line=>line.startsWith('Browse-only mode')))return {membership:'ULTRA',checkedAt:new Date().toISOString(),source:'native-chrome'};
          if(lines.includes('Sign in with Google'))return {error:'请在原生 Chrome 中登录 Project Genie',source:'native-chrome'};
        } else {
          menu=await cdp.evaluate(`(()=>{const e=${menuExpression};if(!e)return null;const r=e.getBoundingClientRect();return r.width>0&&r.height>0?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);
          if(menu)break;
        }
      } else if(location.host==='accounts.google.com')return {error:'请在原生 Chrome 中完成该服务的 Google 授权',source:'native-chrome'};
      await delay(250);
    }
    if(name==='genie')throw new Error('Project Genie 未返回可验证的会员状态');
    if(!menu)throw new Error('未找到已登录账户菜单，请打开服务确认登录');
    let match=lines.map(line=>line.match(spec.credit)).find(Boolean);
    if(!match){
      await cdp.call('Page.bringToFront',{});
      if(name==='flow')await cdp.evaluate(`(()=>{const e=${menuExpression};if(!e)throw new Error('账户菜单已消失');e.click()})()`);
      else await cdp.click(menu.x,menu.y);
      for(let attempt=0;attempt<24;attempt++){
        lines=await cdp.evaluate(linesExpression);
        match=lines.map(line=>line.match(spec.credit)).find(Boolean);
        if(match)break;
        if(attempt===7&&name==='flow')await cdp.evaluate(`(()=>{const e=${menuExpression};if(e&&e.getAttribute('aria-expanded')==='false')e.click()})()`);
        await delay(250);
      }
    }
    if(!match)throw new Error('账户菜单未显示可读取的积分余额');
    const identity=await cdp.evaluate(`(()=>{const e=${menuExpression};return ${name==='flow'?"e?.getAttribute('aria-label')":"e?.innerText.split('\\n')[0]"}||''})()`);
    return {balance:Number(match[1].replaceAll(',','')),membership:lines.find(line=>/^(ULTRA|MEMBER)$/i.test(line))||null,identity,reset:lines.find(line=>line.startsWith('Resets '))||null,checkedAt:new Date().toISOString(),fresh:true,source:'native-chrome'};
  } finally {cdp.close();await studioClosePage(tab.id);}
}

let nativeQuery;
export async function getCreativeBalances(){
  if(!nativeQuery)nativeQuery=(async()=>{
    const data={};
    for(const [name,spec] of Object.entries(services)){
      try{data[name]=await queryNativeService(name,spec);}
      catch(error){data[name]={error:error.message,source:'native-chrome'};}
    }
    return data;
  })().finally(()=>{nativeQuery=undefined;});
  return nativeQuery;
}
