import fsp from 'node:fs/promises';
import path from 'node:path';

const [command, tool, ...rest] = process.argv.slice(2);
if (!command || command === 'help' || command === '--help') {
  console.log('ProxyDesk Agent CLI\n  node agent.mjs tools\n  node agent.mjs openapi\n  node agent.mjs call <tool> <JSON>\n  node agent.mjs call <tool> --file <JSON文件>\n  node agent.mjs health');
  process.exit(0);
}
const configPath=process.env.PROXYDESK_AGENT_CONFIG || path.join(process.env.APPDATA,'proxydesk','agent-gateway.json');
const config=JSON.parse(await fsp.readFile(configPath,'utf8'));
const url=new URL(config.baseUrl);
if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/'||url.username||url.password||url.search||url.hash)throw new Error('网关地址必须是本机 HTTP 地址');
if(typeof config.token!=='string'||!/^[a-f0-9]{64}$/.test(config.token))throw new Error('网关访问配置无效');
let route;
let body;
if(command==='tools')route='/v1/tools';
else if(command==='openapi')route='/v1/openapi.json';
else if(command==='health')route='/health';
else if(command==='call'){
  if(!/^[a-z_]+$/.test(tool||''))throw new Error('需要有效的工具名称');
  route=`/v1/tools/${tool}`;
  body=JSON.parse(rest[0]==='--file'?await fsp.readFile(rest[1],'utf8'):rest.join(' ')||'{}');
}else throw new Error('未知命令，请使用 help');
const response=await fetch(new URL(route,url),{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${config.token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(3700000),redirect:'error'});
const result=await response.json();
if(!response.ok)throw new Error(result.error||`HTTP ${response.status}`);
console.log(JSON.stringify(result.result??result,null,2));
