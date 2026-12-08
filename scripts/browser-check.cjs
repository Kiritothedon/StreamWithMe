const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
 const { createApp } = await import('../server.js');
 const app = createApp(); app.server.listen(0, '127.0.0.1');
 await new Promise(resolve => app.server.once('listening', resolve));
 const base = `http://127.0.0.1:${app.server.address().port}`;
 let browser;
 try {
 browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true});
 const errors=[];
 const context = await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route('https://media.example.test/movie.webm',route=>{
 const data=fs.readFileSync(require('node:path').join(__dirname,'fixtures/video.webm'));
 const range=route.request().headers()['range'];
 if(range){const [,start,end]=/bytes=(\d+)-(\d*)/.exec(range); const a=Number(start),b=end?Number(end):data.length-1; return route.fulfill({status:206,contentType:'video/webm',headers:{'accept-ranges':'bytes','content-range':`bytes ${a}-${b}/${data.length}`},body:data.subarray(a,b+1)});}
 return route.fulfill({status:200,contentType:'video/webm',headers:{'accept-ranges':'bytes'},body:data});
 });
 const host=await context.newPage(), guest=await context.newPage();
 for(const p of [host,guest])p.on('pageerror',e=>errors.push(e.message));
 await host.goto(base);
 await host.locator('#join-button').waitFor({state:'visible'});
 await host.locator('#name').fill('Host'); await host.locator('#join-button').click();
 await host.locator('#room').waitFor({state:'visible'});

 const invite=host.url(); await guest.goto(invite); await guest.locator('#name').fill('Guest'); await guest.locator('#join-button').click();
 await guest.locator('#room').waitFor({state:'visible'});
 await host.locator('#count').filter({hasText:'2'}).waitFor();
 assert.equal(await guest.locator('#load').isDisabled(),true);
 await host.locator('#media-url').fill('https://media.example.test/movie.webm'); await host.locator('#load').click();
 await host.waitForFunction(()=>!document.getElementById('play').disabled);
 await guest.waitForFunction(()=>document.querySelector('video')?.readyState>=1);
 await host.locator('#play').click();
 await guest.waitForFunction(()=>!document.querySelector('video').paused);
 await host.waitForTimeout(1500);
 const hp=await host.locator('video').evaluate(v=>v.currentTime), gp=await guest.locator('video').evaluate(v=>v.currentTime);
 assert.ok(Math.abs(hp-gp)<1.2,`drift ${hp} ${gp}`);
 await host.locator('#seek').fill('25'); await host.locator('#seek').dispatchEvent('change');
 await guest.waitForFunction(()=>document.querySelector('video').currentTime>=24);
 await host.locator('#play').click(); await guest.waitForFunction(()=>document.querySelector('video').paused);
 await host.locator('#message').fill('<img src=x onerror=alert(1)>'); await host.locator('#chat-form button').click();
 await guest.locator('#messages li').filter({hasText:'<img src=x onerror=alert(1)>'}).waitFor();
 assert.equal(await guest.locator('#messages img').count(),0);
 await guest.reload(); await guest.locator('#join-button').click(); await guest.locator('#room').waitFor({state:'visible'});
 await guest.waitForFunction(()=>document.querySelector('video')?.currentTime>=24);
 await host.close(); await guest.waitForFunction(()=>!document.getElementById('load').disabled);
 await guest.setViewportSize({width:390,height:844});

 assert.ok(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
 await guest.goto(base);
 assert.ok(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'lobby overflow');
 assert.deepEqual(errors,[]);
 console.log('PASS: two-browser join, host controls, direct-video play/pause/seek, drift <1.2s, chat escaping, late join, host transfer, mobile layout; no page errors.');
 } finally { await browser?.close(); await app.close(); }
})().catch(e=>{console.error(e);process.exit(1)});
