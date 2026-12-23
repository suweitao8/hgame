import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';

const browser = await chromium.launch({channel:'chrome'});
const page = await browser.newPage();
const widths = [1420,1280,1024,981,980,768,761,760,640,561,560,430,390,360,320];
const issues = [];
async function inspect(label,selector,paired=false) {
  for (const width of widths) {
    await page.setViewportSize({width,height:840});
    const problems=await page.locator(selector).evaluateAll((bars,paired)=>{
      const errors=[];
      for (const bar of bars) {
        if (!bar.clientWidth) continue;
        const children=[...bar.children].filter(c=>c.offsetWidth&&c.offsetHeight);
        const bounds=bar.getBoundingClientRect();
        const picker = bar.querySelector('#stage-version:not([hidden])');
        if (picker && picker.clientWidth < 80) errors.push(['version width',picker.clientWidth]);
        if(bar.matches('.hgame-filter-row')){
          const search=bar.previousElementSibling.getBoundingClientRect();
          if(Math.abs(search.top-bounds.top)>2)errors.push(['search/filter','split']);
        }
        if (bar.scrollWidth>bar.clientWidth+1 || bounds.right>innerWidth+1)
          errors.push([bar.className||bar.id,'overflow',bar.scrollWidth,bar.clientWidth]);
        if (paired && children.length>1) {
          const boxes=children.map(c=>c.getBoundingClientRect());
          if (Math.max(...boxes.map(b=>b.top))>=Math.min(...boxes.map(b=>b.bottom)))
            errors.push([bar.className,'split',bar.clientWidth,boxes.map(b=>Math.round(b.width))]);
        }
      }
      return errors;
    },paired);
    if(problems.length)issues.push([label,width,problems]);
    if(process.env.CAPTURE && [1420,390,561].includes(width) && label==='views')
      await page.locator('.production-bar').screenshot({path:process.env.CAPTURE+width+'.png'});
  }
}
try {
  await page.goto((process.env.WEBASSET_URL || 'http://127.0.0.1:4174/')+'#characters');
  const name = process.argv[2] || '甚尔';
  await page.locator('[data-character]').filter({hasText:name}).first().click({timeout:5000});
  await page.locator('[data-step=design]').click();
  for(const tab of await page.locator('#design-tabs button:visible').all()){
    await tab.click();
    await inspect(await tab.getAttribute('data-asset-stage'),'.production-bar,.production-bar nav,#design-tabs',true);
  }
  if (name === '甚尔') {
    await page.locator('[data-asset-stage=views]').click();
    await page.locator('#stage-version:visible').waitFor({timeout:4000});
  }

  for(const stage of ['high','refine','low','motion']){
    const button=page.locator('[data-step='+stage+']');
    if(!await button.isVisible()) continue;
    await button.click();
    await inspect(stage,'.production-bar,.production-bar nav',true);
  }
  // Exercise every saved variant and verification badge without waiting for 3D downloads.
  const batch=await page.evaluate(()=>{
    const bar=document.querySelector('.production-bar');
    const nav=bar.querySelector('nav'), picker=bar.querySelector('#stage-version');
    const actors=[...document.querySelectorAll('[data-character]')];
    const failures=[];
    let checks=0;
    function check(id,stage){
      for(const width of [1006,899,667,624,698,486,479,513,393,314,383,343,313,273]){
        bar.style.width=width+'px';
        const a=nav.getBoundingClientRect(), z=picker.getBoundingClientRect();
        if(nav.scrollWidth>nav.clientWidth+1 || bar.scrollWidth>bar.clientWidth+1 ||
          (z.width && (z.top>=a.bottom || z.left<a.right || z.width<80)))
          failures.push([id,stage,width,z.width]);
        checks++;
      }
      bar.style.width='';
    }
    for(const actor of actors){
      actor.click();
      for(const btn of nav.querySelectorAll('button:not([hidden])')){
        btn.click();
        if(btn.dataset.step==='design'){
          for(const sub of document.querySelectorAll('#design-tabs button:not([hidden])')){
            sub.click();
            check(actor.dataset.character,sub.dataset.assetStage);
          }
        } else check(actor.dataset.character,btn.dataset.step);
      }
    }
    return {actors:actors.length,checks,failures};
  });
  console.log(batch.actors,'characters,',batch.checks,'layout checks');
  issues.push(...batch.failures);
  for (const section of ['scenes','music','audio','studio']) {
    await page.setViewportSize({width:1420,height:840});
    const tab=page.locator('#nav-'+section);
    if(!await tab.isVisible()) continue;
    await tab.click();
    const view = await tab.getAttribute('aria-controls');
    await page.locator('#'+view).waitFor({state:'visible',timeout:4000});
    if(section==='music'){
      const toggle = page.locator('#prompt-toggle');
      if(await toggle.getAttribute('aria-expanded')!=='true') await toggle.click();
      await page.locator('#prompt-list').waitFor({state:'visible',timeout:4000});
    }
    if(section==='music') await inspect(section, '.prompt-options',true);
    await inspect(section,'.site-header,.main-nav,.asset-sidebar-tools,.hgame-filter-row,.hgame-stage-header,.prompt-options,.hgame-controls');
  }
  console.log(JSON.stringify(issues));
  assert.equal(issues.length,0);
} finally { await browser.close(); }
