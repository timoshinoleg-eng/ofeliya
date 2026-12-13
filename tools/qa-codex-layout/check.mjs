// Local regression evidence. Only synthetic save data; external network blocked.
// Capture actual rounded fill rectangles, not constants derived from MenuScene.
// Test the alpha of visible glyphs, not just line height or a text query.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
const out='.tmp-browser-smoke/codex-'+(process.env.BASELINE?'before':'after');
mkdirSync(out,{recursive:true});
const rows=[];
const tabs=['СИНЕРГИИ','ЛЕГЕНДАРНЫЕ','МАСТЕРСТВО'];
const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
function inspect(label) {
  const scene=window.__game.scene.getScene('Menu');
  const root=scene.codexOverlay;
  const body=root.list.find(x=>x.type==='Container' && x.list.some(y=>y.type==='Graphics'));
  const dock=root.getByName('ofeliya-meta-dock');
  const dockTop=Math.min(...dock.list.filter(x=>x.type==='Rectangle').map(x=>x.getBounds().top));
  const items=body.list;
  function bounds(x) {
    const {x:left,y:top,right,bottom}=x.getBounds();
    return {left,top,right,bottom};
  }
  const controls=root.list.filter(x=>x.type==='Text'&&x.input?.enabled).map(x=>({
    text:x.text,...bounds(x),hitWidth:x.input.hitArea.width*x.scaleX,hitHeight:x.input.hitArea.height*x.scaleY,
    hitLeft:x.getBounds().left+x.input.hitArea.x*x.scaleX,
    hitTop:x.getBounds().top+x.input.hitArea.y*x.scaleY,
    underline:root.list[root.list.indexOf(x)+1]?.visible
  }));
  if (!controls.find(t=>t.text===label)?.underline) throw Error('tab not selected: '+label);
  const pointer=(r,x,y)=>{
    if (x<r.left || y<r.top || x>=r.right || y>=r.bottom) return false;
    const dx=Math.max(0,r.left+r.radius-x,x-(r.right-r.radius));
    const dy=Math.max(0,r.top+r.radius-y,y-(r.bottom-r.radius));
    return dx*dx+dy*dy<=r.radius*r.radius;
  };
  const cards=[];
  for(const [index,x] of items.entries()) {
    if(x.type!=='Graphics') continue;
    const r=window.qaSurfaces.get(x);
    if(!r) throw Error('surface has no recorded fill');
    const a=x.getWorldTransformMatrix().transformPoint(r.x,r.y);
    const b=x.getWorldTransformMatrix().transformPoint(r.x+r.w,r.y+r.h);
    cards.push({index,left:a.x,top:a.y,right:b.x,bottom:b.y,radius:r.radius,alpha:r.alpha});
  }
  const texts=[];
  for(const [index,x] of items.entries()) {
    if(x.type!=='Text'||!x.visible || !x.alpha) continue;
    const b=bounds(x), c=x.canvas, w=c.width,h=c.height;
    const pixels=c.getContext('2d').getImageData(0,0,w,h).data;
    // Mastery draws two cards and then a free-standing list of tracks.
    // Never assign the branch list to the last mastery card.
    const current=label==='МАСТЕРСТВО'
      ? (x.text.includes('Стандарт —')?cards[0]:x.text.includes('Напряжение —')?cards[1]:null)
      : cards.filter(r=>r.index<index).at(-1);
    const later=cards.filter(r=>r.index>index);
    let first=Infinity,last=-Infinity,right=-Infinity,left=Infinity;
    let cut=0,belowCard=0,beyondDock=0,side=0,above=0,ink=0;
    for(let v=0;v<h;v++) for(let u=0;u<w;u++) {
      if(pixels[4*(v*w+u)+3]<128) continue;
      const px=b.left+(u+0.5)*(b.right-b.left)/w;
      const py=b.top+(v+0.5)*(b.bottom-b.top)/h;
      first=Math.min(py,first);last=Math.max(py,last);
      left=Math.min(px,left);right=Math.max(px,right);
      ink++;
      if(later.some(r=>r.alpha>=0.9&&pointer(r,px,py))) cut++;
      if(current && py>=current.bottom) belowCard++;
      if(current && py<current.top) above++;
      if(current && (px<current.left || px>=current.right)) side++;
      if(py>=dockTop) beyondDock++;
    }
    if(!ink) throw Error('no visible glyphs for '+x.text);
    texts.push({index,text:x.text,font:x.style.fontSize,lines:x.getWrappedText().length,wrapped:x.getWrappedText(),box:b,
      ink:{first,last,left,right,pixels:ink},cut,belowCard,beyondDock,side,above,
      clearanceToNext:later.length?later[0].top-last:null});
  }
  return {label,controls,cards,dockTop,texts,masked:Boolean(body.mask),dockGap:dockTop-Math.max(...cards.map(c=>c.bottom)),
    badge:root.list.find(x=>x.text?.startsWith('Открыто записей:'))?.text};
}
async function actions(page,start,suffix,out,tabs) {
  // Drive the real canvas, never Phaser .emit() or menu handlers directly.
  const frames=()=>page.evaluate(async()=>{
    for(let i=0;i<3;i++) await new Promise(r=>window.__game.events.once('postrender',r));
  });
  const snap=()=>page.evaluate(()=>{
    const s=window.__game.scene.getScene('Menu'), r=s.codexOverlay;
    const keyboard=s.input.keyboard;
    const info={focus:document.activeElement?.getAttribute('aria-label')?.split('.')[0],
      game:window.__game.scene.isActive('Game'),listeners:[s.input.listenerCount('wheel'),
        s.input.listenerCount('pointerdown'),keyboard?.listenerCount('keydown')],
      overlay:Boolean(r),tasks:Boolean(s.questBoard),collection:Boolean(s.collectionBoard)};
    if(!r)return info;
    const tabs=r.list.filter(x=>x.type==='Text'&&x.input?.enabled);
    const body=r.getByName('ofeliya-codex-body');
    const dock=r.getByName('ofeliya-meta-dock');
    const point=o=>{const b=o.getBounds();return {x:b.centerX,y:b.centerY,w:b.width,h:b.height};};
    const buttons=tabs.map(t=>({label:t.text,...point(t),active:r.list[r.list.indexOf(t)+1].visible}));
    const hit=r.getByName('ofeliya-codex-scroll-hit');
    return {...info,buttons,selected:buttons.find(t=>t.active)?.label,
      close:point(r.getByName('ofeliya-modal-close-hit')),
      quest:point(dock.getByName('ofeliya-meta-dock-tasks')),
      collectionTab:point(dock.getByName('ofeliya-meta-dock-collection')),
      scroll:hit?point(hit):null,clipped:Boolean(body.mask),offset:0-body.y,
      finalBottom:body.list.filter(x=>x.type==='Text').at(-1).getBounds().bottom,
      ring:s.children.getByName('ofeliya-menu-keyboard-focus').commandBuffer.length};
  });
  const press=async key=>{await page.keyboard.press(key);await frames();return snap();};
  const tap=async ({x,y},dy=0)=>{await page.touchscreen.tap(x,y+dy);await frames();return snap();};
  const screenshot=tag=>page.screenshot({path:out+'/'+suffix+'-'+tag+'.png',scale:'css'});
  await page.locator('canvas').first().focus();
  const initial=await snap();
  let s=initial;
  for(let i=0;i<10&&!s.focus?.toUpperCase().includes('КОДЕКС');i++)s=await press('Tab');
  assert.ok(s.focus?.toUpperCase().includes('КОДЕКС'),'keyboard cannot reach Codex');
  const from=s.focus;
  s=await press('Enter');
  assert.equal(s.selected,tabs[0]);
  const first=await press('Tab');
  assert.equal(first.focus,tabs[0]);
  s=await press('ArrowDown');
  assert.equal(s.focus,tabs[1]);
  assert.ok(s.ring>0);
  s=await press('Enter');
  assert.equal(s.selected,tabs[1]);
  await screenshot('focus');
  let scrolling=null;
  if (start.height<=500) {
    assert.ok(s.scroll&&s.clipped,'no viewport for a short screen');
    const before=s;
    const bottom=s.scroll.y+s.scroll.h/2;
    assert.ok(s.finalBottom>bottom,'fixture requires overflow');
    const last=await press('End');
    assert.ok(last.offset>0 && last.finalBottom<=bottom,'last line not reachable');
    assert.deepEqual(last.quest,before.quest);
    assert.deepEqual(last.buttons,before.buttons);
    assert.equal((await press('Home')).offset,0);
    assert.ok((await press('PageDown')).offset>0);
    assert.equal((await press('PageUp')).offset,0);
    await page.mouse.move(s.scroll.x,s.scroll.y);
    await page.mouse.wheel(0,900);
    await page.waitForFunction(()=>window.__game.scene.getScene('Menu').codexOverlay.getByName('ofeliya-codex-body').y<0);
    await frames();
    assert.equal((await snap()).offset,last.offset);
    const cd=await page.context().newCDPSession(page);
    async function drag(x,y,target) {
      const send=(type,ys)=>cd.send('Input.dispatchTouchEvent',{type,touchPoints:ys.map(py=>({x,y:py,id:4}))});
      await send('touchStart',[y]);
      for(let i=1;i<=8;i++) await send('touchMove',[y+(target-y)*i/8]);
      await send('touchEnd',[]);
      await frames();return snap();
    }
    await press('Home');
    const swiped=await drag(s.scroll.x,s.scroll.y+75,s.scroll.y-75);
    assert.equal(swiped.selected,tabs[1]);
    assert.equal(swiped.offset,last.offset);
    await screenshot('scroll-end');
    s=await tap(s.buttons[0]);
    assert.equal(s.selected,tabs[0]);
    assert.equal(s.offset,0);
    s=await tap(s.buttons[1]);
    const overTab=await drag(s.buttons[2].x,s.scroll.y,s.buttons[2].y);
    assert.equal(overTab.selected,tabs[1],'drag released above text must not switch tabs');
    const overDock=await drag(s.quest.x,s.scroll.y,s.quest.y);
    assert.equal(overDock.selected,tabs[1],'drag must not open quests');
    const overClose=await drag(s.close.x,s.scroll.y,s.close.y);
    assert.equal(overClose.selected,tabs[1],'drag must not dismiss Codex');
    await cd.detach();
    scrolling={before,last,swiped,overTab,overDock,overClose};
    await page.locator('canvas').first().focus();
  }
  s=await press('ArrowDown');
  assert.equal(s.focus,tabs[2]);
  s=await press('Space');
  assert.equal(s.selected,tabs[2]);
  assert.equal((await press('Tab')).focus,'Закрыть Кодекс');
  assert.match((await press('Tab')).focus,/ЗАДАЧИ/i);
  assert.match((await press('Tab')).focus,/КОЛЛЕКЦИЯ/i);
  assert.match((await press('Shift+Tab')).focus,/ЗАДАЧИ/i);
  const closed=await press('Escape');
  assert.equal(closed.overlay,false);
  assert.equal(closed.game,false);
  assert.equal(closed.focus,from);
  assert.deepEqual(closed.listeners,initial.listeners);
  const reopened=await tap(start);
  for(const p of [reopened.close,reopened.quest,reopened.collectionTab]) assert.ok(p.h>=44&&p.w>=44);
  const touches=[];
  for(const dy of [-19,19]) for (const i of [1,2,0]) {
    const state=await tap(reopened.buttons[i],dy);
    assert.equal(state.selected,tabs[i],'edge tap must select '+tabs[i]+' @'+dy);
    touches.push({dy,selected:state.selected});
  }
  const dismissed=await tap(reopened.close);
  assert.equal(dismissed.overlay,false);
  assert.deepEqual(dismissed.listeners,initial.listeners);
  const third=await tap(start);
  const nav=await tap(third.collectionTab);
  assert.equal(nav.overlay,false);
  assert.equal(nav.collection,true);
  assert.equal(nav.game,false);
  return {suffix,initial,first,closed,scrolling,touches,dismissed,nav};
}

async function run(browser,origin,width,height,renderer,full) {
  const suffix=[width,height,renderer,full?'full':'empty'].join('-');
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:width<350?1:2,
    hasTouch:true,isMobile:true,serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try {
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if (u.origin!==origin) return route.fulfill({status:200,contentType:'application/javascript',body:''});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status:404,json:{ok:false}});
      return route.continue();
    });
    await page.addInitScript(full=>{
      localStorage.setItem('ofeliya_save_v1',JSON.stringify({runs:full?53:1,muted:true,
        evolutionsSeen:full?['prism','halo','singularity']:[],
        legendarySeen:full?['split-geometry','lysis-chain','zero-point','core-predator','myocardial-rhythm','last-carrier']:[],
        standardCampaignClears:full?12:0,strainedCampaignClears:full?5:0,
        bestCampaignClearMs:full?555000:0,bestStrainedCampaignClearMs:full?605000:0}));
    },full);
    await page.goto(origin+'/?renderer='+renderer+'&video=0',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.__game?.scene.isActive('Menu'));
    const start=await page.evaluate(async()=>{
      await document.fonts.ready;
      const game=window.__game,scene=game.scene.getScene('Menu');
      window.qaSurfaces=new WeakMap();
      const graphics=scene.add.graphics;
      scene.add.graphics=function(...args){
        const g=graphics.apply(this,args);
        let alpha;
        const fillStyle=g.fillStyle, rounded=g.fillRoundedRect;
        g.fillStyle=function(color,a=1){alpha=a;return fillStyle.apply(this,arguments);};
        g.fillRoundedRect=function(x,y,w,h,radius) {
          window.qaSurfaces.set(this,{x,y,w,h,radius,alpha});
          return rounded.apply(this,arguments);
        };
        return g;
      };
      const {centerX:x,centerY:y}=scene.children.getByName('ofeliya-menu-nav-codex').getBounds();
      return {x,y,width:scene.scale.width,height:scene.scale.height,renderer:game.renderer.gl?'webgl':'canvas'};
    });
    assert.deepEqual([start.width,start.height,start.renderer],[width,height,renderer]);
    if(process.env.ACTIONS) {
      const report=await actions(page,start,suffix,out,tabs);
      assert.deepEqual(errors,[]);
      rows.push(report);
      writeFileSync(out+'/actions.json',JSON.stringify(rows,null,2));
      console.log('PASS keyboard, focus, touch, dismissal'+(report.scrolling?', drag + wheel + keys':''),suffix);
      return;
    }
    await page.touchscreen.tap(start.x,start.y);
    await page.waitForFunction(()=>window.__game.scene.getScene('Menu').codexOverlay);
    for(const [i,label] of tabs.entries()) {
      if(i) {
        const {x,y}=await page.evaluate(t=>{
          const root=window.__game.scene.getScene('Menu').codexOverlay;
          const {centerX:x,centerY:y}=root.list.find(x=>x.text===t).getBounds();
          return {x,y};
        },label);
        await page.touchscreen.tap(x,y);
      }
      await page.evaluate(async()=>{for(let i=0;i<3;i++) await new Promise(resolve=>window.__game.events.once('postrender',resolve));});
      const row=await page.evaluate(inspect,label);
      assert.equal(row.cards.length,[3,6,2][i]);
      assert.ok(row.badge?.includes(full?'9/9':'0/9'));
      assert.ok(row.cards.every(x=>x.alpha>=0.9));
      if (i===1) assert.equal(row.texts.length,full?13:7);
      if(i===0) assert.equal(row.texts.length,8);
      const issues=row.texts.filter(t=>t.cut||t.belowCard||t.beyondDock||t.side||t.above);
      rows.push({...row,width,height,renderer,full,errors});
      writeFileSync(out+'/proof.json',JSON.stringify(rows,null,2));
      console.log('OBSERVED',suffix,i,'issues',issues.length,'covered lines',issues.filter(t=>t.cut).length,
        'min gap',Math.min(...row.texts.map(x=>x.clearanceToNext??Infinity)));
      if((!full&&i===0)||(full&&i!==0)) await page.screenshot({path:out+'/'+suffix+'-'+i+'.png',scale:'css'});
    }
    const pt=await page.evaluate(()=>{
      const root=window.__game.scene.getScene('Menu').codexOverlay;
      const {centerX:x,centerY:y}=root.getByName('ofeliya-modal-close-hit').getBounds();
      return {x,y};
    });
    await page.touchscreen.tap(pt.x,pt.y);
    await page.waitForFunction(()=>!window.__game.scene.getScene('Menu').codexOverlay && !window.__game.scene.isActive('Game'));
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}
let browser;
try {
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({executablePath:process.env.OFELIYA_CHROME_PATH || chromium.executablePath(),args:[
    '--disable-dev-shm-usage','--disable-accelerated-2d-canvas','--enable-webgl','--use-angle=swiftshader',
    '--enable-unsafe-swiftshader','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  if (process.env.ACTIONS) {
    for(const [w,h] of [[320,480],[390,480],[320,568],[390,844]]) {
      for(const renderer of ['canvas','webgl']) await run(browser,origin,w,h,renderer,true);
    }
    assert.equal(rows.length,8);
  } else {
    for(const [width,height] of [[320,568],[390,844],[360,640],[320,649],[320,650]]) {
      for(const renderer of (height===568||height===844?['canvas','webgl']:['canvas'])) {
        for(const full of [false,true]) await run(browser,origin,width,height,renderer,full);
      }
    }
    assert.equal(rows.length,42);
    const bad=rows.filter(r=>r.texts.some(t=>t.cut||t.belowCard||t.beyondDock||t.side||t.above)
      ||r.masked || r.dockGap<0 || r.controls.length!==3 || r.controls.some((a,i)=>
        a.hitHeight<44 || a.hitWidth<44 || a.hitLeft<0 || a.hitLeft+a.hitWidth>r.width
        || a.right>r.width || a.left<0 || a.hitTop+a.hitHeight>r.texts[0].ink.first
        || (i>0 && (r.controls[i-1].hitLeft+r.controls[i-1].hitWidth>a.hitLeft || r.controls[i-1].right>a.left))));
    console.log('PANELS',rows.length,'covered by next card',rows.filter(r=>r.texts.some(t=>t.cut)).length,
      'target or ink failures',bad.length);
    assert.equal(bad.length,0,'Codex hit areas, glyphs or dock clearances violated');
    assert.ok(rows.filter(r=>r.label==='ЛЕГЕНДАРНЫЕ'&&r.full).every(r=>
      r.texts.every(t=>t.lines===1||t.wrapped.at(-1).trim().length>3)), 'orphaned unit in legendary effects');
  }
} finally {await browser?.close();await server.close();}
