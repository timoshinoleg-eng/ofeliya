// Chromium test of the real menu and persistence-backed Codex; test-only fixtures.
// Use an isolated local VITE_RELEASE_MATRIX_QA=1 build. No external traffic.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { OFELIYA_URL: url, EXPECT_SHA, RENDERER = 'canvas', CHROMIUM_PATH, OUT } = process.env;
assert.equal(new URL(url).hostname, '127.0.0.1');
const key = 'ofeliya_save_v1';
const names = ['Геометрия раскола', 'Цепь лизиса', 'Нулевая точка', 'Хищник ядра', 'Ритм миокарда', 'Последний носитель'];
const legend = ['split-geometry','lysis-chain','zero-point','core-predator','myocardial-rhythm','last-carrier'];
const evos = ['prism','halo','singularity'];
const profiles = {
  full: { evolutionsSeen: evos, legendarySeen: legend, runs: 99, standardCampaignClears: 2, bestCampaignClearMs: 555000, strainedCampaignClears: 1, bestStrainedCampaignClearMs: 605000 },
  fresh: { evolutionsSeen: [], legendarySeen: [], runs: 0 },
  partial: { evolutionsSeen: ['prism','halo','prism'], legendarySeen: ['zero-point','last-carrier'], runs: 7 }
};
const normalize = t => t.replace(/\s+/g, ' ').trim().toLowerCase();
const sizes = [[320,520],[320,568],[390,844]];
(async () => {
  const browser = await chromium.launch({executablePath:CHROMIUM_PATH});
  try {
    for (const [width,height] of sizes) for (const [profile, state] of Object.entries(profiles)) {
      const id = width+'x'+height+'-'+profile;
      const ctx = await browser.newContext({ viewport:{width,height}, hasTouch:true, isMobile:true, deviceScaleFactor:1, reducedMotion:'reduce', serviceWorkers:'block' });
      const p = await ctx.newPage(), errors=[];
      p.on('pageerror', e => errors.push(e.message));
      await ctx.route(/^https?:/, r => r.request().url().startsWith(url) ? r.continue() : r.abort());
      await p.addInitScript(({key,state}) => localStorage.setItem(key,JSON.stringify(state)),{key,state});
      const c = await ctx.newCDPSession(p);
      const finger=(type,x,y)=>c.send('Input.dispatchTouchEvent',{type,touchPoints:y==null?[]:[{x,y,id:1}]});
      const screenshot=async tag=>{if(OUT) await p.screenshot({path:OUT+'/'+id+'-'+tag+'.png'})};
      const read=()=>p.evaluate(()=>{
        const g=window.__game,m=g.scene.getScene('Menu'),root=m.codexOverlay, nodes=[];
        function visit(o,body=false) {
          if(!o.visible||!o.alpha)return;
          if(o.list) return o.list.forEach(k=>visit(k,body||o.name==='ofeliya-codex-body'));
          if(!o.getBounds||(!o.text&&!o.input&&!o.name))return;
          const {x,y,width:w,height:h}=o.getBounds();
          nodes.push({x,y,w,h,body,n:o.name,t:o.text,s:parseFloat(o.style?.fontSize),font:o.style?.fontFamily,active:!!o.input?.enabled});
        }
        if(root)visit(root);else m.children.list.forEach(o=>visit(o));
        return nodes;
      });
      const texts=async()=>normalize((await read()).filter(o=>o.t).map(o=>o.t).join('|'));
      const get=async n=>(await read()).find(o=>o.n===n);
      const point=async n=>{
        const b=await get(n);
        assert(b?.active && b.w>=44 && b.h>=44 && b.x>=-1 && b.x+b.w<=width+1 && b.y>=-1 && b.y+b.h<=height+1,n+': '+JSON.stringify(b));
        return [Math.round(b.x+b.w/2), Math.round(b.y+b.h/2)];
      };
      const tap=async n=>{await p.touchscreen.tap(...await point(n));await p.waitForTimeout(200)};
      const cancel=async n=>{await finger('touchStart',...await point(n));await finger('touchCancel');await p.waitForTimeout(130)};
      const swipe=async()=>{
        const start=height-85;
        await finger('touchStart',width/2,start);
        for(let i=1;i<=6;i++){await finger('touchMove',width/2,Math.round(start+(120-start)*i/6));await p.waitForTimeout(24)}
        await finger('touchEnd');await p.waitForTimeout(400);
      };
      const verify=async tag=>{
        const all=await read(), body=all.filter(o=>o.body&&o.t);
        assert(body.length>0);
        for(const o of body) {
          assert(o.s>=13 && /system-ui/.test(o.font), JSON.stringify(o));
          assert(o.x>=-1 && o.x+o.w<=width+1, JSON.stringify(o));
          for(const n of body) if(o!==n) {
            const overlap=Math.min(o.x+o.w,n.x+n.w)-Math.max(o.x,n.x)>1 && Math.min(o.y+o.h,n.y+n.h)-Math.max(o.y,n.y)>1;
            assert(!overlap, tag+': overlapping text '+JSON.stringify([o,n]));
          }
        }
        for(const o of all.filter(o=>o.active && o.n && o.n!=='ofeliya-codex-scroll-hit'))assert(o.w>=44&&o.h>=44,JSON.stringify(o));
        for(const dest of ['codex','collection','lab','strains','tasks'])assert(await get('ofeliya-meta-dock-'+dest));
        const flat=await texts();
        legend.forEach((k,i)=>{if(!state.legendarySeen.includes(k))assert(!flat.includes(normalize(names[i])),'leaked '+k+' in '+tag)});
        assert(!flat.includes('???'));
        await screenshot(tag);
      };
      const storage=()=>p.evaluate(key=>localStorage.getItem(key),key);
      try {
        await p.goto(url+'?renderer='+RENDERER,{waitUntil:'domcontentloaded'});
        await p.waitForFunction(()=>window.__game?.scene.isActive('Menu'));
        if(EXPECT_SHA)assert.equal(await p.evaluate(async()=>(await(await fetch('release.json')).json()).release),EXPECT_SHA);
        assert.equal(await p.evaluate(()=>window.__game.renderer.type),RENDERER==='webgl'?2:1);
        await p.waitForTimeout(400);
        const before=await storage();
        await tap('ofeliya-menu-nav-codex');
        await screenshot('entry');
        const prism=await texts();
        assert(prism.includes('белковые шипы')&&prism.includes('проникновение'),id+' missing actual recipe after unlock');
        assert.match(prism,/пробивание \+1/);
        assert.match(prism,/на одном этапе/);
        assert.match(prism,/iii/);assert.match(prism,/\bii\b/);
        assert(prism.includes(({fresh:0,partial:4,full:9})[profile]+'/9'));
        if(profile==='full')assert.match(prism,/может выпасть «геометрия раскола»/);
        await verify('prism');
        await cancel('ofeliya-codex-halo'); assert.equal(await texts(),prism);
        await tap('ofeliya-codex-halo');
        const halo=await texts();
        assert.match(halo,/капсидные спутники/);assert.match(halo,/подвижный штамм или быстрая репликация/);
        assert.match(halo,/защита не меняется/);await verify('halo');
        if(!(await get('ofeliya-codex-singularity'))?.active)await swipe();
        await tap('ofeliya-codex-singularity');
        const wave=await texts();
        assert.match(wave,/мембранный импульс/);assert.match(wave,/рнк-аффинитет/);await verify('wave');
        if(profile==='full')assert.match(wave,/может выпасть «цепь лизиса»/);
        await tap('ofeliya-codex-legends');await verify('legends');
        const l=await texts();
        legend.forEach((k,i)=>assert.equal(l.includes(normalize(names[i])),state.legendarySeen.includes(k),k));
        if(profile==='full'){
          for(const effect of ['45%','30%','2,5 с','+75%','только в сердце','25% рнк'])assert(l.includes(effect),effect);
          const bottom=async()=>Math.max(...(await read()).filter(o=>o.body&&o.t).map(o=>o.y+o.h));
          for(let i=0;i<5&&await bottom()>height-51;i++)await swipe();
          assert(await bottom()<=height-51,'last legend reachable');
          await screenshot('legends-end');
        }else { assert.match(l,/выбери|выбирай/); assert.match(l,/кампан/); assert.match(l,/за забег/); }
        await tap('ofeliya-codex-mastery');await verify('mastery');
        const m=await texts();
        for (const t of ['стандарт','напряжение','снарядный штамм','орбитальный контроль','инфекция'])assert(m.includes(t),t);
        if(profile==='full'){for (const t of ['09:15','10:05'])assert(m.includes(t));}
        if(profile==='fresh')assert((await read()).find(o=>o.t==='Дальше: Гипершип'),'proper case');
        if(profile==='partial')for(const t of ['1/2','2/2','0/2'])assert(m.includes(t));
        await p.keyboard.press('Escape');await p.waitForTimeout(180);
        assert(!(await get('ofeliya-codex-mastery')));
        assert.equal(await storage(),before);assert.deepEqual(errors,[]);
        console.log(id,RENDERER,'PASS');
      }catch(e){await screenshot('failure');throw e}finally{await ctx.close()}
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
