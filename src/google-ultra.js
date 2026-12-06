import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const distro = process.env.PROXYDESK_COLAB_DISTRO || 'Ubuntu-24.04';
const user = process.env.PROXYDESK_COLAB_USER || 'colab';
const home = `/home/${user}`;
const prefix = ['-d', distro, '-u', user, '--'];
const cli = `${home}/.local/bin/colab`;
const adc = `${home}/.config/gcloud/application_default_credentials.json`;
const python = `${home}/.local/share/uv/tools/google-colab-cli/bin/python`;
const accelerators = new Set(['CPU', 'T4', 'L4', 'A100', 'H100', 'G4']);
const benefitUrls = Object.freeze({
  benefits: 'https://me.developers.google.com/benefits',
  aiStudio: 'https://aistudio.google.com/billing',
  colab: 'https://colab.research.google.com/',
  cloud: 'https://console.cloud.google.com/billing',
  drive: 'https://drive.google.com/',
  firebase: 'https://studio.firebase.google.com/',
  skills: 'https://skills.google/',
  flow: 'https://labs.google/fx/tools/flow',
  music: 'https://www.flowmusic.app/',
  genie: 'https://labs.google/fx/projectgenie',
  musicSettings: 'https://www.flowmusic.app/settings',
  payments: 'https://payments.google.com/',
  one: 'https://one.google.com/',
  notebooklm: 'https://notebooklm.google.com/',
  gemini: 'https://gemini.google.com/'
});

export function colabArguments(args) {
  return [...prefix, cli, '--auth=adc', ...args];
}

async function wsl(args, timeout = 60000) {
  const { stdout } = await exec('wsl.exe', args, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
  return stdout.trim();
}

export async function runColab(args, timeout = 60000) {
  return wsl(colabArguments(args), timeout);
}

export async function getColabUsage() {
  const output = await runColab(['usage']);
  const balance = output.match(/Current balance:\s*([\d,.]+)\s+compute units/i);
  const rate = output.match(/Usage rate:\s*([\d,.]+)\/hr/i);
  const assignments = output.match(/Active assignments:\s*(\d+)/i);
  if (!balance || !rate || !assignments) throw new Error(`无法读取 Colab 额度：${output}`);
  const number = value => Number(value.replaceAll(',', ''));
  return { balance: number(balance[1]), rate: number(rate[1]), assignments: Number(assignments[1]), checkedAt: new Date().toISOString() };
}

export function getColabSessions() {
  return runColab(['sessions']);
}

export async function getGoogleIdentity() {
  const code = "import google.auth; from google.auth.transport.requests import AuthorizedSession; c,_=google.auth.default(); r=AuthorizedSession(c).get('https://openidconnect.googleapis.com/v1/userinfo',timeout=15); r.raise_for_status(); print(r.json()['email'])";
  const email = await wsl([ ...prefix, python, '-c', code ]);
  if (!email.includes('@')) throw new Error('Google OAuth 未返回账号邮箱');
  return { email };
}

export async function getGoogleBillingAccounts() {
  const output = await wsl([...prefix, 'env', `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE=${adc}`, 'gcloud', 'billing', 'accounts', 'list', '--format=json']);
  const accounts = JSON.parse(output);
  if (!Array.isArray(accounts)) throw new Error('Cloud Billing 返回的数据格式不正确');
  return accounts.map(({ name, displayName, open }) => ({ name, displayName, open }));
}

function sessionName(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value)) throw new Error('运行环境名称必须包含 1 至 64 个英文字母、数字、下划线、点或连字符，并以字母或数字开头');
  return value;
}

export async function manageColabSession(action, options = {}) {
  const name = sessionName(options.name);
  if (action === 'new') {
    if (!accelerators.has(options.gpu)) throw new Error('不支持的 GPU 型号');
    const args = ['new', '--session', name];
    if (options.gpu !== 'CPU') args.push('--gpu', options.gpu);
    return runColab(args, 180000);
  }
  if (action === 'stop' || action === 'status') return runColab([action, '--session', name], 60000);
  throw new Error('不支持的运行环境操作');
}

export async function openUltraBenefit(id) {
  const url = benefitUrls[id];
  if (!url || !Object.hasOwn(benefitUrls, id)) throw new Error('未知的 Google 权益入口');
  const serial = process.env.PROXYDESK_MUMU_SERIAL || '127.0.0.1:7555';
  const opts = { windowsHide: true, timeout: 15000, encoding: 'utf8' };
  await exec('adb', ['connect', serial], opts);
  const { stdout } = await exec('adb', ['-s', serial, 'get-state'], opts);
  if (stdout.trim() !== 'device') throw new Error('MuMu 模拟器尚未连接');
  const result = await exec('adb', ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, '-p', 'com.android.chromium'], opts);
  if (/Error:|Exception|unable to resolve/i.test(result.stdout + result.stderr)) throw new Error(result.stdout + result.stderr);
  return { ok: true, url };
}
