import { connectTab, withCreativeBrowser } from './creative-entitlements.js';
import { setTimeout as delay } from 'node:timers/promises';

export async function withAssetPage(host, handler) {
  return withCreativeBrowser(async (tabs, port) => {
    const tab = tabs.find(t => t.type === 'page' && new URL(t.url).protocol === 'https:' && new URL(t.url).hostname === host);
    if (!tab) throw new Error(`请先在 MuMu 打开 ${host} 并登录`);
    const cdp = connectTab(tab, port);
    try {
      await cdp.call('Page.bringToFront', {});
      return await handler(cdp);
    } finally { cdp.close(); }
  });
}

export async function findControl(cdp, selector, options = {}) {
  return cdp.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(e=>{const r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.width>0&&r.height>0&&!e.disabled&&getComputedStyle(e).visibility!=='hidden'&&hit&&(hit===e||e.contains(hit))}).filter(e=>${options.text ? `e.innerText.trim().split('\\n').includes(${JSON.stringify(options.text)})` : 'true'}).map(e=>({rect:e.getBoundingClientRect().toJSON(),checked:e.getAttribute('aria-checked'),text:e.innerText,value:e.value,aria:e.getAttribute('aria-label')}))[0]`);
}

export async function clickControl(cdp, selector, options = {}) {
  const control = await findControl(cdp, selector, options);
  if (!control) throw new Error(`操作控件不可用：${options.text || selector}`);
  const { x, y, width, height } = control.rect;
  await cdp.click(x+width/2,y+height/2);
  return control;
}

export async function fillControl(cdp, selector, text) {
  await clickControl(cdp, selector);
  await cdp.call('Input.dispatchKeyEvent', {type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});
  await cdp.call('Input.dispatchKeyEvent', {type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});
  await cdp.call('Input.insertText',{text});
  const control = await findControl(cdp, selector);
  if ((control?.value ?? control?.text)?.trim() !== text.trim()) throw new Error(`输入内容校验失败：${selector}`);
}

export async function waitControl(cdp, selector, options = {}, timeout = 15000) {
  const until = Date.now()+timeout;
  do {
    const control = await findControl(cdp, selector, options);
    if (control) return control;
    await delay(300);
  } while (Date.now()<until);
  throw new Error(`等待控件超时：${options.text || selector}`);
}

export async function prepareInstrumental(cdp, prompt) {
  const sound = '[aria-label="Sound description"]';
  if (!await findControl(cdp, sound)) {
    const open = await findControl(cdp, '[aria-label="Open compose panel"]');
    await clickControl(cdp, open ? '[aria-label="Open compose panel"]' : '[aria-label="Toggle compose panel"]');
    await waitControl(cdp, sound);
  }
  const mode = await findControl(cdp, '[aria-label="Toggle instrumental mode"]');
  if (!mode) throw new Error('纯音乐开关不可用');
  if (mode.checked !== 'true') await clickControl(cdp, '[aria-label="Toggle instrumental mode"]');
  await fillControl(cdp, sound, prompt);
  const checked = await findControl(cdp, '[aria-label="Toggle instrumental mode"]');
  if (checked?.checked !== 'true') throw new Error('纯音乐开关状态校验失败');
  await waitControl(cdp, 'button', {text:'Generate'});
}
