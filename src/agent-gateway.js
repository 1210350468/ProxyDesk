import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as z from 'zod/v4';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { getColabUsage, getColabSessions, getGoogleBillingAccounts, manageColabSession, runColab, openUltraBenefit } from './google-ultra.js';
import { getCreativeBalances } from './creative-entitlements.js';
import { studioStatus, studioCredits } from './studio-provider.js';

const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const session = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const provider = z.enum(['antigravity','web','asterbridge']);
const gpu = z.enum(['CPU','T4','L4','A100','H100','G4']);
const linuxFile = z.string().min(1).max(2048).refine(s=>s.startsWith('/')&&!s.includes('\0'));

export function createAgentGateway({ root, version, tasks, serviceStatus, fetchModels, getQuota, music }) {
  const configPath = path.join(root,'agent-gateway.json');
  const host = '127.0.0.1';
  const port = 8339;
  const baseUrl = `http://${host}:${port}`;
  let httpServer;
  let token;
  const tools = new Map();
  const add = (name, description, schema, handler, readOnly = false) => tools.set(name,{name,description,schema,handler,readOnly});
  const none = z.object({});
  const resourceList = async () => ({ version, gateway:baseUrl, services: Object.fromEntries(Object.entries(await serviceStatus()).map(([name,value])=>[name,{running:value.running,port:value.port}])), capabilities: [
    {service:'antigravity',mode:'existing-api',tools:['models_list','quota_get']},
    {service:'studiowright',mode:'native-chrome-cli',tools:['studio_status','quota_get','task_submit'],kinds:['image','video','music'],note:'默认创作接口，使用本机独立 Chrome 登录环境和 Flow 会员额度'},
    {service:'gemini-web',mode:'optional-async-tasks',tools:['task_submit'],kinds:['image','video'],note:'仅显式指定 engine=gemini-web，模型可用性需查询'},
    {service:'flow-music',mode:'async-tasks',tools:['task_submit','music_tasks'],kinds:['music'],note:'MuMu 登录账号的真实会员积分'},
    {service:'colab',mode:'cli',tools:['colab_sessions','colab_session','colab_execute','colab_transfer'],note:'执行用户项目提供的程序，包括三维生成工作流程'},
    {service:'flow',mode:'studio-and-web',tools:['quota_get','service_open','task_submit']},
    {service:'project-genie',mode:'membership-and-web',tools:['quota_get','service_open']},
    {service:'google-cloud',mode:'billing-and-web',tools:['quota_get','service_open'],note:'结算账户启用及赠金领取需用户确认'},
    {service:'drive',mode:'web',tools:['service_open']}
  ] });
  add('resource_list','列出真实接口能力和本地服务状态。',none,resourceList,true);
  add('studio_status','查询原生 StudioWright CLI 安装及登录资料状态。',none,studioStatus,true);
  add('models_list','读取指定现有代理的真实模型列表。',z.object({provider}),({provider})=>fetchModels(provider),true);
  add('quota_get','查询指定服务的余额或结算状态。Studio 的 Flow 余额来自最近视频回执，音乐余额实时读取。',z.object({service:z.enum(['colab','creative','studio','cloud','antigravity'])}),async ({service})=>{
    if(service==='studio')return studioCredits();
    if(service==='colab')return getColabUsage();
    if(service==='cloud')return getGoogleBillingAccounts();
    if(service==='antigravity')return getQuota();
    const data=await getCreativeBalances();
    return Object.fromEntries(Object.entries(data).map(([name,value])=>{const {identity,...rest}=value;return [name,rest];}));
  },true);
  add('service_open','在已登录的 MuMu 浏览器中打开会员服务。',z.object({service:z.enum(['benefits','aiStudio','colab','cloud','drive','firebase','skills','flow','music','genie','musicSettings','payments','one','notebooklm','gemini'])}),({service})=>openUltraBenefit(service));
  add('task_submit','提交异步资产任务。默认通过 StudioWright 原生 Chrome；视频必须指定 maxCredits，重复 requestId 返回已有任务。',z.object({requestId:identifier,project:z.string().min(1).max(100),kind:z.enum(['image','video','music']),name:z.string().min(1).max(100),prompt:z.string().min(1).max(4000),engine:z.enum(['studio','gemini-web','mumu-music']).default('studio'),model:z.enum(['nano-banana-2.1','nano-banana-pro','nano-banana-2-lite','omni-flash-1.2','veo-lite','lyria-3.5','lyria-3-pro']).optional(),aspect:z.enum(['16:9','9:16','4:3','3:4','1:1']).optional(),durationSeconds:z.number().int().min(3).max(15).optional(),maxCredits:z.number().int().min(0).optional(),references:z.array(z.string().min(1).max(2048)).max(4).default([]),dependsOn:z.array(identifier).max(32).default([]),minMusicBalance:z.number().int().min(0).default(100),approved:z.literal(true)}).superRefine((input,ctx)=>{
    const invalid=message=>ctx.addIssue({code:'custom',message});
    if(input.engine==='mumu-music'&&input.kind!=='music')invalid('MuMu 旧接口仅支持音乐');
    if(input.engine==='gemini-web'&&input.kind==='music')invalid('此接口仅支持图片及视频');
    if(input.engine==='studio'&&input.kind==='video'&&input.maxCredits===undefined)invalid('视频必须指定最大积分');
    if(input.references.length&&(input.engine!=='studio'||input.kind!=='image'))invalid('参考图仅支持 Studio 图片任务');
    const models={image:['nano-banana-2.1','nano-banana-pro','nano-banana-2-lite'],video:['omni-flash-1.2','veo-lite'],music:['lyria-3.5','lyria-3-pro']};
    if(input.model&&!models[input.kind].includes(input.model))invalid('模型与资产类型不一致');
    if(input.kind==='video'&&input.aspect&&!['16:9','9:16'].includes(input.aspect))invalid('视频画幅仅支持 16:9 和 9:16');
  }),input=>tasks.submit(input));
  add('task_list','列出持久化任务，可按项目过滤。',z.object({project:z.string().optional()}),async ({project})=>(await tasks.list()).filter(t=>!project||t.request.project===project),true);
  add('task_status','查询任务的持久化状态、服务端编号、结果路径及错误信息。',z.object({id:identifier}),({id})=>tasks.read(id),true);
  add('task_cancel','取消尚未提交给生成服务的任务。',z.object({id:identifier}),({id})=>tasks.cancel(id));
  add('asset_search','检索已经保存的生成资产。',z.object({project:z.string().optional(),kind:z.enum(['image','video','music']).optional(),query:z.string().optional()}),async ({project,kind,query})=>(await tasks.list()).filter(t=>t.status==='completed'&&(!project||t.request.project===project)&&(!kind||t.request.kind===kind)&&(!query||`${t.request.name} ${t.request.prompt}`.toLowerCase().includes(query.toLowerCase()))),true);
  add('asset_export','将已生成文件复制到现有绝对目录，不覆盖已有文件。',z.object({id:identifier,directory:z.string().min(1).max(2048)}),({id,directory})=>tasks.exportAsset(id,directory));
  add('music_tasks','查询 ProxyDesk 原有音乐资产任务记录。',none,()=>music.list(),true);
  add('colab_sessions','读取 Colab 当前运行实例。',none,()=>getColabSessions(),true);
  add('colab_session','创建、检查或释放命名 Colab 实例。创建会消耗 CU，结束工作后必须释放。',z.object({action:z.enum(['new','status','stop']),name:session,gpu:gpu.optional(),approved:z.boolean().default(false)}),async input=>{
    if(input.action==='new'&&(!input.approved||!input.gpu))throw new Error('创建 GPU 实例需确认使用 CU 并指定设备');
    return manageColabSession(input.action,input);
  });
  add('colab_execute','在现有 Colab 实例执行 WSL 中的 Python 文件，返回命令输出。需要用户批准，调用完成后由调用者释放实例。',z.object({name:session,file:linuxFile,timeoutSeconds:z.number().int().min(10).max(3600).default(600),approved:z.literal(true)}),({name,file,timeoutSeconds})=>runColab(['exec','--session',name,'--file',file,'--timeout',String(timeoutSeconds)],(timeoutSeconds+30)*1000));
  add('colab_transfer','通过 Colab CLI 在 WSL 与现有运行实例之间传输文件。',z.object({name:session,direction:z.enum(['upload','download']),localPath:linuxFile,remotePath:linuxFile,approved:z.literal(true)}),({name,direction,localPath,remotePath})=>runColab([direction,'--session',name,...(direction==='upload'?[localPath,remotePath]:[remotePath,localPath])],180000));
  const describe = () => [...tools.values()].map(({name,description,schema,readOnly})=>({name,description,inputSchema:z.toJSONSchema(schema),readOnly}));
  async function invoke(name,args) {
    const tool=tools.get(name);
    if(!tool)throw new Error('未知的 Agent 工具');
    return tool.handler(tool.schema.parse(args??{}));
  }
  function createMcp() {
    const server=new McpServer({name:'proxydesk-agent',version});
    for(const tool of tools.values())server.registerTool(tool.name,{description:tool.description,inputSchema:tool.schema.shape,annotations:{readOnlyHint:tool.readOnly}},async args=>{
      const result=await invoke(tool.name,args);
      return {content:[{type:'text',text:JSON.stringify(result,null,2)}]};
    });
    return server;
  }
  async function start() {
    if(httpServer)return;
    await fsp.mkdir(root,{recursive:true});
    const existing=await fsp.stat(configPath).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(existing){const data=JSON.parse(await fsp.readFile(configPath,'utf8'));token=data.token;}
    else {token=randomBytes(32).toString('hex');await fsp.writeFile(configPath,JSON.stringify({baseUrl,token},null,2),{flag:'wx',mode:0o600});}
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new Error('Agent 网关访问配置无效');
    const api=createMcpExpressApp({host});
    api.get('/health',(_req,res)=>res.json({status:'ok',service:'ProxyDesk Agent Gateway',version}));
    api.use((req,res,next)=>{
      if(req.headers.origin && ![baseUrl].includes(req.headers.origin))return res.status(403).json({error:'Origin rejected'});
      const auth=String(req.headers.authorization||'');
      const expected=`Bearer ${token}`;
      if(Buffer.byteLength(auth)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(auth),Buffer.from(expected)))return res.status(401).json({error:'Agent access token required'});
      next();
    });
    api.get('/v1/tools',(_req,res)=>res.json(describe()));
    api.get('/v1/openapi.json',(_req,res)=>res.json({openapi:'3.1.0',info:{title:'ProxyDesk Agent Gateway',version},servers:[{url:baseUrl}],paths:Object.fromEntries(describe().map(t=>[`/v1/tools/${t.name}`,{post:{summary:t.description,requestBody:{required:true,content:{'application/json':{schema:t.inputSchema}}},responses:{'200':{description:'Tool result'},'400':{description:'Invalid request'}},security:[{bearerAuth:[]}]}}])),components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer'}}}}));
    api.post('/v1/tools/:name',async(req,res)=>{
      try{res.json({result:await invoke(req.params.name,req.body)});}catch(error){res.status(400).json({error:String(error.message).slice(0,1000)});}
    });
    api.post('/mcp',async(req,res)=>{
      const server=createMcp();const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
      res.on('close',()=>{transport.close();server.close();});
      try{await server.connect(transport);await transport.handleRequest(req,res,req.body);}catch(error){if(!res.headersSent)res.status(500).json({jsonrpc:'2.0',error:{code:-32603,message:String(error.message)},id:null});}
    });
    api.get('/mcp',(_req,res)=>res.sendStatus(405));api.delete('/mcp',(_req,res)=>res.sendStatus(405));
    httpServer=await new Promise((resolve,reject)=>{const server=api.listen(port,host,()=>resolve(server));server.once('error',reject);});
    tasks.start();
  }
  function stop(){tasks.stop();httpServer?.close();httpServer=null;}
  return {start,stop,info:()=>({baseUrl,mcpUrl:`${baseUrl}/mcp`,configPath,running:Boolean(httpServer),version}),mcpConfig:()=>{if(!token)throw new Error('Agent 网关尚未启动');return {mcpServers:{proxydesk:{type:'http',url:`${baseUrl}/mcp`,headers:{Authorization:`Bearer ${token}`}}}};}};
}
