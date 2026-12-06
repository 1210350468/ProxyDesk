import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fsp from 'node:fs/promises';

const exec = promisify(execFile);
const executable = process.env.PROXYDESK_STUDIOWRIGHT_EXE || path.join(process.env.USERPROFILE || '', '.local','bin','sw.exe');
const profile = process.env.PROXYDESK_STUDIOWRIGHT_PROFILE || 'default';
export const studioSource = 'git+https://github.com/umutkocak/studiowright@4f260a12d0e2f85d84b6258d67678d7ff79c2dfa';

async function run(args,timeout=900000) {
  const {stdout}=await exec(executable,['--profile',profile,...args],{windowsHide:true,timeout,maxBuffer:16*1024*1024,encoding:'utf8',env:{...process.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
  return stdout.trim();
}

export async function studioStatus() {
  const version=await run(['--version'],10000);
  const profiles=await run(['auth','list'],10000);
  const line=profiles.split(/\r?\n/).find(s=>s.trim().startsWith(profile+' '));
  return {version,profile,profilePresent:Boolean(line),signInReported:Boolean(line&&!line.includes('(not signed in)')),checkedAt:new Date().toISOString()};
}

export async function studioCredits() {
  const text=await run(['credits'],90000);
  const flow=text.match(/^Flow:\s*([\d,]+(?:\.\d+)?) credits \(after the video at ([^\r\n]+)\)\r?$/m);
  const music=text.match(/^Flow Music:\s*([\d,]+(?:\.\d+)?) credits \(([^\r\n]+)\)\r?$/m);
  if(!music)throw new Error('StudioWright 未返回音乐积分');
  return {flow:flow?{balance:Number(flow[1].replaceAll(',','')),observedAt:flow[2],fresh:false}:{balance:null,fresh:false},music:{balance:Number(music[1].replaceAll(',','')),plan:music[2],checkedAt:new Date().toISOString()}};
}

export async function studioLogin(service) {
  if(!['flow','music'].includes(service))throw new Error('未知创作服务');
  const url=service==='music'?'https://www.flowmusic.app/':'https://flow.google.com/';
  const child=spawn(executable,['--profile',profile,'auth','login','--url',url],{detached:true,stdio:'ignore',windowsHide:true});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  child.unref();
  return {started:true,service};
}

export async function studioGenerate(request,directory) {
  await fsp.mkdir(directory,{recursive:true});
  if((await fsp.readdir(directory)).length)throw new Error('输出目录已有文件，请核对原任务');
  const common=['--out',directory,'--json'];
  let args;
  if(request.kind==='image')args=['image',request.prompt,'--model',request.model||'nano-banana-2.1','--aspect',request.aspect||'16:9','--count','1',...common];
  else if(request.kind==='video'){
    if(!Number.isInteger(request.maxCredits)||request.maxCredits<0)throw new Error('视频任务需要指定最大积分');
    args=['video',request.prompt,'--model',request.model||'veo-lite','--aspect',request.aspect||'16:9','--duration',String(request.durationSeconds||8),'--max-credits',String(request.maxCredits),'--count','1',...common];
  }else if(request.kind==='music'){
    const credits=await studioCredits();
    if(credits.music.balance<request.minMusicBalance)throw new Error('音乐余额低于任务指定的最低余额');
    args=['music','create',request.prompt,'--title',request.name,'--model',request.model||'lyria-3.5','--format','wav',...common];
  }else throw new Error('未知资产类型');
  for(const ref of request.references||[])args.push('--ref',ref);
  const result=JSON.parse(await run(args));
  const extensions={image:/\.(png|jpg|jpeg|webp)$/i,video:/\.mp4$/i,music:/\.wav$/i};
  const files=(await fsp.readdir(directory,{withFileTypes:true})).filter(entry=>entry.isFile()&&extensions[request.kind].test(entry.name));
  if(!files.length)throw new Error('StudioWright 未保存有效成品文件');
  return {files:files.map(entry=>path.join(directory,entry.name)),providerResult:result};
}
