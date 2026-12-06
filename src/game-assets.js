import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { withAssetPage, findControl, clickControl, prepareInstrumental } from './asset-browser.js';

const exec = promisify(execFile);
const host = 'www.flowmusic.app';
const sessionPattern = /^https:\/\/www\.flowmusic\.app\/session\/[0-9a-f-]{36}$/i;
const options = { windowsHide:true, timeout:60000, encoding:'utf8' };

export function createGameAssets(root) {
  const tasks = path.join(root,'tasks');
  const outputs = path.join(root,'outputs');
  const lockFile = path.join(root,'browser-operation.lock');
  const serial = process.env.PROXYDESK_MUMU_SERIAL || '127.0.0.1:7555';
  const adb = async (...args) => (await exec('adb',['-s',serial,...args],options)).stdout.trim();
  async function init() { await fsp.mkdir(tasks,{recursive:true}); await fsp.mkdir(outputs,{recursive:true}); }
  function taskPath(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('任务编号无效');
    return path.join(tasks,`${id}.json`);
  }
  async function save(task) {
    task.updatedAt = new Date().toISOString();
    const file = taskPath(task.id);
    const pending = file+'.'+randomUUID()+'.pending';
    await fsp.writeFile(pending,JSON.stringify(task,null,2),'utf8');
    await fsp.rename(pending,file);
    return task;
  }
  async function load(id) { return JSON.parse(await fsp.readFile(taskPath(id),'utf8')); }
  async function list() {
    await init();
    const files = (await fsp.readdir(tasks)).filter(name=>/^[0-9a-f-]{36}\.json$/i.test(name));
    return (await Promise.all(files.map(file=>fsp.readFile(path.join(tasks,file),'utf8').then(JSON.parse)))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }
  async function exclusively(fn) {
    await init();
    const lock = await fsp.open(lockFile,'wx');
    try { await lock.writeFile(String(process.pid)); return await fn(); }
    finally { await lock.close(); await fsp.unlink(lockFile); }
  }
  async function create({name,prompt}) {
    if (typeof name!=='string'||!name.trim()||name.length>100||typeof prompt!=='string'||!prompt.trim()||prompt.length>4000) throw new Error('请填写资产名称及有效提示词');
    await init();
    return save({id:randomUUID(),provider:'flow-music',type:'instrumental',name:name.trim(),prompt:prompt.trim(),status:'queued',createdAt:new Date().toISOString()});
  }
  async function sessionPage(task,fn) {
    if (!sessionPattern.test(task.sessionUrl)) throw new Error('生成会话地址无效');
    return withAssetPage(host,async cdp=>{
      const current = await cdp.evaluate('location.origin+location.pathname');
      if (current!==task.sessionUrl) {
        await cdp.call('Page.navigate',{url:task.sessionUrl});
        for (let i=0;i<40;i++) {
          await delay(300);
          const ready=await cdp.evaluate('location.origin+location.pathname=== '+JSON.stringify(task.sessionUrl)+' && document.body.innerText.includes("Producer")');
          if (ready) break;
          if (i===39) throw new Error('生成会话加载超时');
        }
      }
      return fn(cdp);
    });
  }
  async function submit(id) {
    return exclusively(async()=>{
      const task=await load(id);
      if(task.status!=='queued')throw new Error('仅允许提交等待执行的任务');
      return withAssetPage(host,async cdp=>{
        await clickControl(cdp,'button',{text:'New session'});
        await delay(700);
        await prepareInstrumental(cdp,task.prompt);
        await save({...task,status:'submitting'});
        await clickControl(cdp,'button',{text:'Generate'});
        for(let i=0;i<40;i++){
          await delay(300);
          const url=await cdp.evaluate('location.origin+location.pathname');
          const body=await cdp.evaluate('document.body.innerText');
          if(sessionPattern.test(url)&&body.includes(task.prompt))return save({...task,status:'submitted',sessionUrl:url});
        }
        throw new Error('提交结果未确认，任务已标记为提交中，请核对服务页面后恢复会话');
      });
    });
  }
  async function adopt(id,sessionUrl) {
    return exclusively(async()=>{
      const task=await load(id);
      if(!['queued','submitting'].includes(task.status))throw new Error('此任务已有生成记录');
      return sessionPage({...task,sessionUrl},async cdp=>{
        const body=await cdp.evaluate('document.body.innerText');
        if(!body.includes(task.prompt))throw new Error('会话提示词与任务不一致');
        return save({...task,status:'submitted',sessionUrl});
      });
    });
  }
  async function inspect(task,cdp) {
    const body=await cdp.evaluate('document.body.innerText');
    if(!body.includes(task.prompt))throw new Error('生成会话与资产任务不匹配');
    const progress=body.match(/(?:^|\n)(\d{1,3})%\nGenerating /);
    const controls=await cdp.evaluate(`Array.from(document.querySelectorAll('button[aria-label]')).map(e=>e.getAttribute('aria-label')).filter(s=>s.startsWith('More options for '))`);
    const songNames=[...new Set(controls.map(s=>s.slice('More options for '.length)))];
    if(progress)return save({...task,status:'submitted',progress:Number(progress[1])});
    if(songNames.length===1)return save({...task,status:'ready',progress:100,songName:songNames[0]});
    if(songNames.length>1)throw new Error('会话包含多个曲目，请人工核对后建立独立任务');
    if(/generation failed|failed to generate|something went wrong/i.test(body))return save({...task,status:'failed',error:'服务页面报告生成失败'});
    return task;
  }
  async function refresh(id) {
    return exclusively(async()=>{
      const task=await load(id);
      if(!['submitted','ready'].includes(task.status))return task;
      return sessionPage(task,cdp=>inspect(task,cdp));
    });
  }
  async function names(){return (await adb('shell','ls','-1','/sdcard/Download')).split(/\r?\n/).filter(Boolean);}
  async function storeFile(task,name) {
    if(!/^[^/\\\r\n]+\.mp3$/i.test(name))throw new Error('音频文件名无效');
    const targetDir=path.join(outputs,task.id);await fsp.mkdir(targetDir,{recursive:true});
    const target=path.join(targetDir,'music.mp3');
    await adb('pull',`/sdcard/Download/${name}`,target);
    const bytes=await fsp.readFile(target);
    if(bytes.length<1024)throw new Error('下载文件不完整');
    return save({...task,status:'downloaded',output:target,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
  async function download(id) {
    return exclusively(async()=>{
      const task=await load(id);
      if(task.status!=='ready')throw new Error('请先确认生成结果已完成');
      const before=new Set(await names());
      await sessionPage(task,async cdp=>{
        const selector=`[aria-label=${JSON.stringify('More options for '+task.songName)}]`;
        if(!await findControl(cdp,selector))throw new Error('请在生成会话中显示曲目操作菜单');
        await clickControl(cdp,selector);
        await clickControl(cdp,'[role=menuitem]',{text:'Download'});
        await save({...task,status:'downloading',downloadBefore:[...before]});
        await clickControl(cdp,'[role=menuitem]',{text:'MP3'});
      });
      return collect(await load(id),120);
    });
  }
  async function collect(task,attempts=1) {
    if(task.status!=='downloading')throw new Error('任务尚未请求下载');
    for(let i=0;i<attempts;i++){
      const files=(await names()).filter(name=>/\.mp3$/i.test(name)&&!task.downloadBefore.includes(name));
      if(files.length>1)throw new Error('发现多个新音频文件，请核对下载结果');
      if(files.length===1)return storeFile(task,files[0]);
      if(i+1<attempts)await delay(1000);
    }
    return task;
  }
  async function collectDownload(id) { return exclusively(async()=>collect(await load(id))); }
  async function importDownload(id,name) {
    return exclusively(async()=>{
      const task=await load(id);
      if(task.status!=='ready')throw new Error('仅允许为已完成的任务导入文件');
      return storeFile(task,name);
    });
  }
  return {create,list,load,submit,adopt,refresh,download,collectDownload,importDownload,outputs};
}
