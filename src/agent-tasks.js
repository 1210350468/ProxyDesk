import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { studioGenerate } from './studio-provider.js';

const terminal = new Set(['completed', 'cancelled', 'blocked', 'failed']);
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;

export function createAgentTasks({ root, music, getProvider, getMusicBalance }) {
  const directory = path.join(root, 'tasks');
  const outputDir = path.join(root, 'outputs');
  let busy = false;
  let timer;
  let stopped = true;
  let writeQueue = Promise.resolve();
  const serialize = fn => {
    const result = writeQueue.then(fn);
    writeQueue = result.then(() => undefined, () => undefined);
    return result;
  };
  const file = id => {
    if (!idPattern.test(id)) throw new Error('任务编号无效');
    return path.join(directory, `${id}.json`);
  };
  const init = async () => { await fsp.mkdir(directory, { recursive: true }); await fsp.mkdir(outputDir, { recursive: true }); };
  const read = async id => JSON.parse(await fsp.readFile(file(id), 'utf8'));
  const save = async task => {
    const record = { ...task, updatedAt: new Date().toISOString() };
    const target = file(record.id);
    const pending = `${target}.${randomUUID()}.pending`;
    await fsp.writeFile(pending, JSON.stringify(record, null, 2), 'utf8');
    await fsp.rename(pending, target);
    return record;
  };
  const list = async () => {
    await init();
    const files = (await fsp.readdir(directory)).filter(name => name.endsWith('.json'));
    return (await Promise.all(files.map(name => read(name.slice(0, -5))))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  };
  async function submit(input) {
    return serialize(async () => {
      await init();
      const id = input.requestId;
      const existing = (await list()).find(task => task.id === id);
      const { approved, ...request } = input;
      if (!approved) throw new Error('提交任务前需要确认使用会员或代理额度');
      if (existing) {
        if (JSON.stringify(existing.request) !== JSON.stringify(request)) throw new Error('任务编号已用于其他请求');
        return existing;
      }
      if (request.dependsOn.includes(id)) throw new Error('任务不能依赖自身');
      for (const parent of request.dependsOn) await read(parent);
      return save({ id, request, status: 'queued', createdAt: new Date().toISOString() });
    });
  }
  async function cancel(id) {
    return serialize(async () => {
      const task = await read(id);
      if (task.status !== 'queued') throw new Error('仅能取消尚未提交的任务；服务端生成任务继续保留原始状态');
      return save({ ...task, status: 'cancelled' });
    });
  }
  async function providerRequest(route, body) {
    const provider = await getProvider('web');
    const response = await fetch(`${provider.baseUrl}/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${provider.apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(180000), redirect: 'error'
    });
    if (!response.ok) throw new Error(`Gemini Web Proxy HTTP ${response.status}`);
    return response;
  }
  function mediaExtension(bytes, type) {
    if (type === 'video' && bytes.length > 12 && bytes.subarray(4, 8).toString() === 'ftyp') return 'mp4';
    if (type === 'image') {
      if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
      if (bytes[0] === 255 && bytes[1] === 216) return 'jpg';
      if (bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP') return 'webp';
    }
    throw new Error('服务返回的文件格式与任务不一致');
  }
  async function complete(task, bytes, type) {
    const extension = mediaExtension(bytes, type);
    const target = path.join(outputDir, `${task.id}.${extension}`);
    await fsp.writeFile(target, bytes);
    return save({ ...task, status: 'completed', output: target, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  async function execute(task) {
    const { kind, prompt, name, minMusicBalance } = task.request;
    if ((task.request.engine || 'studio') === 'studio') {
      const result = await studioGenerate(task.request, path.join(outputDir,task.id));
      const assets = [];
      for (const output of result.files) {
        const bytes = await fsp.readFile(output);
        if(kind==='music') {
          if(bytes.subarray(0,4).toString()!=='RIFF'||bytes.subarray(8,12).toString()!=='WAVE')throw new Error('音频文件格式无效');
        } else mediaExtension(bytes,kind);
        assets.push({output,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
      }
      return save({...task,status:'completed',...assets[0],assets});
    }
    if (kind === 'music') {
      const quota = await getMusicBalance();
      if (quota.error || !Number.isFinite(quota.balance)) throw new Error(quota.error || '音乐余额不可用');
      if (quota.balance < minMusicBalance) throw new Error('音乐余额低于任务指定的最低余额');
      const item = await music.create({ name, prompt });
      task = await save({ ...task, status: 'submitting', musicId: item.id, balanceBefore: quota.balance });
      const result = await music.submit(item.id);
      return save({ ...task, status: 'submitted', sessionUrl: result.sessionUrl });
    }
    task = await save({ ...task, status: 'submitting' });
    if (kind === 'image') {
      const response = await providerRequest('chat/completions', { model: 'gemini-image', messages: [{ role: 'user', content: prompt }], stream: false });
      const body = await response.json();
      const content = body.choices?.[0]?.message?.content;
      const match = typeof content === 'string' && content.match(/data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)/);
      if (!match) throw new Error('Gemini Web Proxy 未返回图片文件');
      return complete(task, Buffer.from(match[1], 'base64'), 'image');
    }
    if (kind === 'video') {
      const response = await providerRequest('videos', { model: 'gemini-video', prompt });
      const body = await response.json();
      if (typeof body.id !== 'string' || !/^video_[a-f0-9]+$/i.test(body.id)) throw new Error('服务未返回有效视频任务编号');
      return save({ ...task, status: 'submitted', upstreamId: body.id });
    }
    throw new Error('任务类型未实现');
  }
  async function advance(task) {
    if (task.status === 'submitting') {
      // 无法确认提交结果时保留记录，避免重复消耗会员额度。
      if (task.musicId) {
        const item = await music.load(task.musicId);
        if (['submitted','ready','downloading','downloaded'].includes(item.status)) return save({ ...task, status:'submitted', sessionUrl:item.sessionUrl });
      }
      return save({ ...task, status: 'blocked', error: '提交结果待核实，禁止自动重复提交' });
    }
    if (task.musicId) {
      let item = await music.load(task.musicId);
      if (item.status === 'submitted') item = await music.refresh(item.id);
      if (item.status === 'ready') item = await music.download(item.id);
      if (item.status === 'downloading') item = await music.collectDownload(item.id);
      if (item.status === 'downloaded') return save({ ...task, status:'completed', output:item.output, bytes:item.bytes, sha256:item.sha256 });
      if (item.status === 'failed') return save({ ...task, status:'failed', error:item.error });
      return save({ ...task, progress:item.progress, sessionUrl:item.sessionUrl });
    }
    if (task.upstreamId) {
      const route = `videos/${encodeURIComponent(task.upstreamId)}`;
      const info = await (await providerRequest(route)).json();
      if (info.status === 'failed') return save({ ...task, status:'failed', error:'视频服务报告生成失败' });
      if (info.status === 'completed') {
        const response = await providerRequest(`${route}/content`);
        return complete(task, Buffer.from(await response.arrayBuffer()), 'video');
      }
      return save({ ...task, upstreamStatus:info.status });
    }
    throw new Error('缺少服务端任务编号');
  }
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const records = await list();
      const current = records.find(task => ['submitted','submitting'].includes(task.status));
      let selected = current;
      if (!selected) selected = await serialize(async () => {
        for (const task of await list()) {
          if (task.status !== 'queued') continue;
          const parents = await Promise.all(task.request.dependsOn.map(read));
          if (parents.some(parent => terminal.has(parent.status) && parent.status !== 'completed')) {
            await save({ ...task, status:'blocked', error:'依赖任务未成功完成' }); continue;
          }
          if (parents.every(parent => parent.status === 'completed')) return save({ ...task, status:'submitting' });
        }
      });
      if (!selected) return;
      try { await (current ? advance(selected) : execute(selected)); }
      catch (error) { await save({ ...await read(selected.id), status:'blocked', error: String(error.message).slice(0,500) }); }
    } finally { busy = false; }
  }
  function start() {
    if (!stopped) return;
    stopped = false;
    timer = setInterval(() => { tick().catch(error => console.error('Agent task worker:', error.message)); }, 2500);
    timer.unref();
  }
  function stop() { stopped = true; clearInterval(timer); }
  async function exportAsset(id, destination) {
    const task = await read(id);
    if (task.status !== 'completed' || !task.output) throw new Error('资产尚未完成');
    if (!path.isAbsolute(destination)) throw new Error('请选择绝对输出目录');
    const directory = await fsp.realpath(destination);
    if (!(await fsp.stat(directory)).isDirectory()) throw new Error('输出目录无效');
    const filename = `${task.id}${path.extname(task.output)}`;
    const output = path.join(directory, filename);
    await fsp.copyFile(task.output, output, constants.COPYFILE_EXCL);
    return { output, bytes: task.bytes, sha256: task.sha256 };
  }
  return { submit, list, read, cancel, start, stop, exportAsset };
}
