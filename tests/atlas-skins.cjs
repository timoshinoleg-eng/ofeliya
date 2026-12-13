// Real mobile menu, clean synthetic profiles, no payment provider calls.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { OFELIYA_URL: url, EXPECT_SHA, RENDERER = 'canvas', CHROMIUM_PATH, OUT, SHOP_TEST } = process.env;
assert.equal(new URL(url).hostname, '127.0.0.1');
const key = 'ofeliya.skins.v1', tones = 'ofeliya.collection.v1';
const catalog = ['strain-zero', 'skin.virulent-magenta', 'skin.abyssal-teal', 'skin.gilded-prime', 'skin.starter-prime'];
const titles = ['Нулевой', 'Вирулентный', 'Бездонный', 'Позолоченный', 'Прайм'];
const art = id => id === catalog[0] ? 'virus-player' : 'skin-tex-' + id.replace('.', '-');
const profiles = {
  new: {},
  tint: { [tones]: { version: 1, unlockedAchievementIds: ['evo_5'], ownedSkinIds: catalog.slice(0,2), selectedSkinId: catalog[1] } },
  saved: { [key]: { owned: [catalog[0],catalog[1],catalog[3]], equippedId: catalog[1] } },
};
const sizes = [[320,520],[320,568],[390,844]];
(async () => {
  const browser = await chromium.launch({executablePath: CHROMIUM_PATH});
  const runs = SHOP_TEST
    ? ['telegram','max','mock','no-bundle','blocked-write','missing-art'].map(s => [320,520,s])
    : sizes.flatMap(([w,h]) => Object.keys(profiles).map(s => [w,h,s]));
  try {
    for(const [width,height,mode] of runs) {
      const id = width+'x'+height+'-'+mode;
      const ctx=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true,deviceScaleFactor:1,serviceWorkers:'block',reducedMotion:'reduce'});
      const p=await ctx.newPage(),errors=[],payment=[];
      p.on('pageerror',e => errors.push(e.message));
      await ctx.route(/^https?:/,r=>{
        const q=r.request().url();
        if (q.includes('/api/pay') || q.includes('/api/shop') || q.includes('/api/invoice')) payment.push(new URL(q).pathname);
        return q.startsWith(url)?r.continue():r.abort();
      });
      const profile=mode==='blocked-write'?'saved':mode;
      await p.addInitScript(state=>{for(const [name,s] of Object.entries(state))localStorage.setItem(name,JSON.stringify(s))},profiles[profile]||{});
      const read=()=>p.evaluate(()=>{
        const m=window.__game.scene.getScene('Menu'),result=[];
        function visit(o,body=false) {
          if(!o.visible||!o.alpha)return;
          if(o.list)return o.list.forEach(c=>visit(c,body||o.name==='ofeliya-skin-gallery-grid'));
          if(!o.getBounds||(!o.text&&!o.input&&!o.name))return;
          const {x,y,width:w,height:h}=o.getBounds();
          result.push({x,y,w,h,body,name:o.name,t:o.text,font:o.style?.fontFamily,size:parseFloat(o.style?.fontSize),tex:o.texture?.key,tint:o.tintTopLeft,active:!!o.input?.enabled});
        }
        m.children.list.forEach(o=>visit(o));
        return result;
      });
      const get=async name=>(await read()).find(o=>o.name===name);
      const texts=async()=>(await read()).filter(o=>o.t&&o.body).map(o=>o.t).join('|');
      const point=async name=>{
        const o=await get(name);
        assert(o?.active&&o.w>=44&&o.h>=44&&o.x>=-1&&o.x+o.w<=width+1&&o.y>=0&&o.y+o.h<=height+1,name+' '+JSON.stringify(o));
        return [Math.round(o.x+o.w/2),Math.round(o.y+o.h/2)];
      };
      const press=async name=>{await p.touchscreen.tap(...await point(name));await p.waitForTimeout(200)};
      const candidate=i=>'ofeliya-skin-gallery-'+catalog[i];
      const finger=await ctx.newCDPSession(p);
      const cancel=async name=>{const [x,y]=await point(name);
        await finger.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x,y}]});
        await finger.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
        await p.waitForTimeout(125);
      };
      const shot=async tag=>{if(OUT)await p.screenshot({path:OUT+'/'+id+'-'+tag+'.png'})};
      const storage=()=>p.evaluate(([key,tones])=>[localStorage.getItem(key),localStorage.getItem(tones)],[key,tones]);
      const open=async()=>{
        await press('ofeliya-menu-nav-strains');
        await p.waitForFunction(()=>{
          const scan=o=>o.name==='ofeliya-skin-gallery-grid'||o.list?.some(scan);
          return window.__game.scene.getScene('Menu').children.list.some(scan);
        },null,{timeout:6000});
        await p.waitForTimeout(330);
      };
      const check=async i=>{
        const nodes=await read(),body=nodes.filter(o=>o.body);
        const preview=await get('ofeliya-skin-preview');
        assert.equal(preview?.tex,art(catalog[i]));
        assert(preview.w>=108&&preview.h>=108);
        if(profile==='tint') assert.equal(preview.tint,i===0?0xff79c6:0xffffff);
        assert.match(await texts(),new RegExp(titles[i]));assert.match(await texts(),/сил[ауеы] /i);
        for(const [j] of catalog.entries())await point(candidate(j));
        for(const o of body.filter(o=>o.t)) {
          assert(o.x>=0&&o.x+o.w<=width+0.01&&o.y>=51&&o.y+o.h<=height-51&&o.size>=13&&/system-ui/.test(o.font),JSON.stringify(o));
          for(const v of body.filter(v=>v.t&&v!==o))assert(!(Math.min(v.x+v.w,o.x+o.w)-Math.max(v.x,o.x)>1&&Math.min(v.y+v.h,o.y+o.h)-Math.max(v.y,o.y)>1),'overlap '+JSON.stringify([v,o]));
        }
      };
      try {
        const variant = mode==='no-bundle'?'telegram&flag.monetization.starter-pack=0':mode;
        await p.goto(url+'?renderer='+RENDERER+(SHOP_TEST?'&flag.storefront.variant='+variant:''),{waitUntil:'domcontentloaded'});
        await p.waitForFunction(()=>window.__game?.scene.isActive('Menu'));
        if(EXPECT_SHA)assert.equal(await p.evaluate(async()=>(await(await fetch('release.json')).json()).release),EXPECT_SHA);
        assert.equal(await p.evaluate(()=>window.__game.renderer.type),RENDERER==='webgl'?2:1);
        await p.waitForTimeout(400);
        if(mode==='missing-art')await p.evaluate(k=>{
          // Inject a loader refusal before bake; deleting a live Phaser texture
          // instead would invalidate the displayed sprite as well.
          const loader=window.__game.scene.getScene('Menu').load;
          const svg=loader.svg;
          loader.svg=function(key,...args){
            if(key!==k)return svg.call(this,key,...args);
            queueMicrotask(()=>this.emit('loaderror',{key}));return this;
          };
        },art(catalog[3]));
        const before=await storage();
        await open();await shot('entry');
        if(!SHOP_TEST)assert.doesNotMatch(await texts(),/★|₽/,'closed shop must not quote a price');
        if(mode==='missing-art') {
          await press(candidate(3));
          assert.match(await texts(),/превью|изображение/i);await shot('unavailable');
          assert(!await get('ofeliya-skin-preview'));
        } else if(mode==='blocked-write') {
          await p.evaluate(k=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(name,val){if(name===k)throw Error('QA');return set.call(this,name,val)}},key);
          await press(candidate(3));await press('ofeliya-skin-equip');assert.match(await texts(),/не удалось/i);
          assert(!/выбран/i.test(await texts()));assert.deepEqual(await storage(),before);
        } else if(SHOP_TEST) {
          await press(candidate(1));await shot('price');
          if (mode==='max'||mode==='mock') {assert.doesNotMatch(await texts(),/★/);assert.match(await texts(),/149\s*₽/);}
          else assert.match(await texts(),/100\s*★/);
          await point('ofeliya-skin-shop');
          await press(candidate(3));await check(3);await shot('gilded');
          assert.match(await texts(),/инвестор.{1,18}500 звёзд/i);
          assert.match(await texts(),mode==='max'||mode==='mock'?/299\s*₽/:/250\s*★/);
          await point('ofeliya-skin-shop');
          await press(candidate(4));await shot('bundle');assert.doesNotMatch(await texts(),/★|₽/);
          if (mode==='no-bundle') { assert(!(await get('ofeliya-skin-shop')));assert.match(await texts(),/недоступен/i); }
          else { await point('ofeliya-skin-shop'); assert.match(await texts(),/набор/i); }
          assert.deepEqual(await storage(),before);
          if(mode==='mock') {
            await cancel('ofeliya-skin-shop');await point('ofeliya-skin-shop');
            await press('ofeliya-skin-shop');await p.waitForFunction(()=>window.__game.scene.isActive('Storefront'),null,{timeout:4000});
            await p.waitForTimeout(290); await shot('store-entry');
            await p.keyboard.press('Escape');await p.waitForFunction(()=>window.__game.scene.isActive('Menu'),null,{timeout:4000});
            assert.deepEqual(await storage(),before);
          }
        } else {
          const initial=profile==='saved'?1:0;
          await check(initial);assert.match(await texts(),/Выбран/);
          assert(!(await get('ofeliya-skin-shop')));
          await cancel(candidate(4));await check(initial);
          for(const i of [1,2,3,4,0]) {
            await press(candidate(i));await check(i);
            assert.doesNotMatch(await texts(),/★|₽/);
            if(!i||i>=3)await shot('pick'+i);
            if(i&&!(profile==='saved'&&[1,3].includes(i))){
              assert.match(await texts(),/магазин.{0,12}недоступен/i);
              assert(!(await get('ofeliya-skin-equip')));assert(!(await get('ofeliya-skin-shop')));
              if(i===4)assert.match(await texts(),/набор/i);
              else assert.match(await texts(),/Трио штаммов/);
              if(i===3)assert.match(await texts(),/инвестор.{1,18}500 звёзд/i);
            }
            assert.deepEqual(await storage(),before);
          }
          if(profile==='saved'){
            await press(candidate(3));await cancel('ofeliya-skin-equip');assert.deepEqual(await storage(),before);
            await press('ofeliya-skin-equip');await check(3);assert.match(await texts(),/Выбран/);
            assert.deepEqual(JSON.parse((await storage())[0]),{...profiles.saved[key],equippedId:catalog[3]});
            await press('ofeliya-skin-gallery-close-hit');await open();await check(3);await shot('equipped');
          }
          await press('ofeliya-skin-tones');await p.waitForTimeout(220);await shot('tones');
          const list=await read();
          assert(list.find(o=>o.t==='Оттенки «Нулевого»'));
          assert(list.find(o=>o.t==='Выбран'));
          if(profile!=='tint')assert(list.find(o=>o.t==='Базовый оттенок'));
          const after=await storage();assert.equal(after[0],profile==='saved'?JSON.stringify({...profiles.saved[key],equippedId:catalog[3]}):before[0]);
          await p.keyboard.press('Escape');await p.waitForTimeout(200);assert(!await get('ofeliya-skin-preview'));
        }
        assert.deepEqual(payment,[]);assert.deepEqual(errors,[]);
        console.log(id,RENDERER,'PASS');
      }catch(e){await shot('failure');throw e}finally{await ctx.close()}
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
