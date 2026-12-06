import { withAssetPage, prepareInstrumental } from '../src/asset-browser.js';

const prompt = process.argv[2];
if (!prompt) throw new Error('需要音乐风格提示词');
await withAssetPage('www.flowmusic.app', async cdp => {
  await prepareInstrumental(cdp,prompt);
  console.log(await cdp.evaluate('document.body.innerText.slice(-1800)'));
});
