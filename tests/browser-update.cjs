const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { chromium } = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const [baseline, release, oldVersion, newVersion] = process.argv.slice(2);
assert.ok(newVersion, 'Usage: node tests/browser-update.cjs old-dist/ new-dist/ old-version new-version');
(async () => {
  let directory = baseline;
  const mime = {js:'text/javascript',mjs:'text/javascript',html:'text/html',css:'text/css',json:'application/json',png:'image/png',webmanifest:'application/manifest+json',wasm:'application/wasm'};
  const server = http.createServer(async (req,res) => {
    const path = new URL(req.url,'http://localhost').pathname.replace(/^\/WorkCalc\//,'') || 'index.html';
    try {const bytes=await fs.readFile(directory + path); res.writeHead(200,{'Content-Type':mime[path.split('.').at(-1)]||'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);}
    catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.SHOPDRAW_CHROMIUM});
    const context = await browser.newContext();
    const page = await context.newPage();
    const url = `http://127.0.0.1:${server.address().port}/WorkCalc/`;
    await page.goto(url);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    assert.equal(await page.evaluate(async () => (await (await fetch('./version.json')).json()).version),oldVersion);
    const legacyImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=";
    const before = await page.evaluate(async image => {
      const s=await import('./storage.js');
      const db=await s.openLibrary();
      await s.createFolder(db,null,'Upgrade folder');
      const [folder]=await s.listEntries(db);
      await s.importPDFs(db,folder.id,[new File(['%PDF-1.7\nUpgrade PDF'],'Upgrade.pdf',{type:'application/pdf'})]);
      const pdf=(await s.listEntries(db)).find(e=>e.kind==='pdf');
      const [calc]=await s.saveCalculators(db,[{name:'Upgrade calculator',parameters:[{id:'W',label:'Width',default:10}],constants:[],tables:[],formulas:[],results:[{id:'output',ref:'W',label:'Output'}],layout:[{kind:'image',alt:'Схема',data:image}]}],undefined,{pdfId:pdf.id});
      await s.updateCalculatorValues(db,calc,new Map([['W',17.5]]));
      const note=await s.createNote(db,folder.id);
      await s.saveNote(db,note,{version:1,children:[{tag:'p',children:['Upgrade note']}]});
      if (s.editLibraryTags) {
        const {definition} = await s.readCalculator(db,calc);
        definition.parameters[0].style = {color:"blue",bold:true};
        definition.tags = [{name:"Upgrade tag",color:"green"}];
        await s.saveCalculators(db,[definition],calc,{},await s.readCalculatorImages(db,{id:calc,definition}));
        await s.editLibraryTags(db,state => { state.assignments[note] = ["upgrade tag"]; });
      }
      db.close();
      return {pdf:pdf.id,calc,note,folder:folder.id};
    }, legacyImage);
    directory = release;
    const other = await context.newPage();
    await other.goto(url);
    await other.waitForFunction(() => !!navigator.serviceWorker.controller);
    let next;
    if (['1.0.3', '1.0.4', '1.0.5', '2.0.0', '2.0.1', '2.0.2', '2.0.3', '2.1.0', '2.5.3', '2.6.0'].includes(oldVersion)) {
      await page.getByText(`Версия ${oldVersion}`, {exact:true}).click();
      await page.getByRole('button', {name:'Провери за обновяване'}).click();
      await page.getByText('Налична е нова версия.', {exact:true}).waitFor();
      await page.getByRole('button', {name:'Обнови',exact:true}).click();
      await page.getByText(/Затворете другите прозорци/).waitFor();
      assert.equal(await page.locator('#app-version').textContent(),oldVersion);
      await other.close();
      await page.getByRole('button',{name:'Обнови',exact:true}).click();
      next = page;
      if (oldVersion === '2.6.0') {
        const deferred = await page.waitForFunction(version => {
          if (document.querySelector('#app-version')?.textContent === version) return 'updated';
          if (document.querySelector('#update-status')?.textContent?.startsWith('Обновяването изчаква')) return 'waiting';
          return false;
        }, newVersion);
        if (await deferred.jsonValue() === 'waiting') {
          await page.close();
          next = await context.newPage();
          await next.goto(url);
          console.log('The waiting update activated after all WorkCalc tabs were closed and reopened.');
        }
      }
    } else {
      await page.evaluate(async () => { const r=await navigator.serviceWorker.getRegistration(); await r.update(); });
      await page.getByText('Налична е нова версия.',{exact:false}).waitFor();
      await page.close();
      assert.equal(await other.evaluate(async () => (await (await fetch('./version.json')).json()).version),oldVersion);
      await other.close();
      next = await context.newPage();
      await next.goto(url);
    }
    await next.waitForFunction(async version => !!navigator.serviceWorker.controller &&
      (await (await fetch('./version.json')).json()).version === version, newVersion);
    await next.waitForFunction(version => document.querySelector('#app-version')?.textContent === version, newVersion).catch(async error => {
      const current = await next.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        const keys = await caches.keys();
        const cacheVersions = [];
        for (const key of keys) {
          const cache = await caches.open(key);
          const appVersion = await cache.match(new URL("version.json", location.href));
          if (appVersion) cacheVersions.push(await appVersion.json());
        }
        return {
          htmlVersion: document.querySelector('#app-version')?.textContent,
          updateStatus: document.querySelector('#update-status')?.textContent,
          active: registration?.active?.state, waiting: registration?.waiting?.state,
          controller: navigator.serviceWorker.controller?.state, cacheVersions,
        };
      });
      throw new Error(JSON.stringify(current), { cause: error });
    });
    assert.equal(await next.locator('#app-version').textContent(),newVersion);
    const after=await next.evaluate(async ids => {
      const s=await import('./storage.js');
      const db=await s.openLibrary();
      const entry=await s.listEntries(db);
      const record=await s.readCalculator(db,ids.calc);
      (await import('./calculator.js')).validateCalculator(record.definition);
      const image=[...(await s.readCalculatorImages(db,record)).values()][0];
      return {
        version:db.version, ids:entry.map(e=>e.id), pdf:await (await s.readPDF(db,ids.pdf)).text(),
        note:(await s.readNote(db,ids.note)).children[0].children[0],
        calc:record.definition.parameters[0].default,
        image:btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer()))),
        links:[...(await s.documentLinks(db,ids.pdf)).linked],
      };
    },before);
    assert.deepEqual(new Set(after.ids),new Set(Object.values(before)));
    assert.deepEqual({...after,ids:[]},{version:8,ids:[],pdf:'%PDF-1.7\nUpgrade PDF',note:'Upgrade note',calc:17.5,image:legacyImage.split(",")[1],links:[before.calc]});
    await context.setOffline(true);
    assert.equal((await next.reload()).fromServiceWorker(),true);
    await next.getByRole('button',{name:'Upgrade folder'}).waitFor();
    console.log(`Chromium: ${oldVersion} → ${newVersion}, cache activation, IndexedDB data and offline reload verified.`);
  } finally {await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
