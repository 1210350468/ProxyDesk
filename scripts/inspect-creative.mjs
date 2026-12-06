import { connectTab, withCreativeBrowser } from '../src/creative-entitlements.js';
import { setTimeout as delay } from 'node:timers/promises';

const host = { flow: 'flow.google.com', music: 'www.flowmusic.app', genie: 'labs.google', benefits: 'me.developers.google.com' }[process.argv[2]];
if (!host) throw new Error('请选择 flow、music、genie 或 benefits');
await withCreativeBrowser(async (tabs, port) => {
  const tab = tabs.find(t => t.type === 'page' && new URL(t.url).hostname === host);
  if (!tab) throw new Error('请打开对应网页');
  const cdp = connectTab(tab, port);
  try {
    await cdp.call('Page.bringToFront', {});
    const action = process.argv[3];
    if (action) {
      const expression = `Array.from(document.querySelectorAll('button,[role=button],a')).find(e=>e.getBoundingClientRect().width>0&&(e.innerText.trim().split('\\n').includes(${JSON.stringify(action)})||e.getAttribute('aria-label')===${JSON.stringify(action)}))?.getBoundingClientRect().toJSON()`;
      const rect = await cdp.evaluate(expression);
      if (!rect) throw new Error(`找不到操作：${action}`);
      await cdp.click(rect.x+rect.width/2,rect.y+rect.height/2);
      await delay(1300);
    }
    const controls = await cdp.evaluate(`Array.from(document.querySelectorAll('button,[role=button],textarea,[contenteditable=true],input,select')).filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight}).map(e=>({tag:e.tagName,text:e.innerText?.slice(0,150),aria:e.getAttribute('aria-label'),placeholder:e.getAttribute('placeholder'),title:e.title,disabled:e.disabled,role:e.getAttribute('role')})).slice(0,60)`);
    console.log(JSON.stringify({url:await cdp.evaluate('location.origin+location.pathname'),controls,text:await cdp.evaluate('document.body.innerText.slice(0,2200)')},null,2));
  } finally { cdp.close(); }
});
