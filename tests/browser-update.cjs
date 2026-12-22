const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const playwright = require(process.env.SHOPDRAW_PLAYWRIGHT || "playwright");
const engine = process.env.WORKCALC_BROWSER || 'chromium';
// The Linux WebKit runner can stall on legacy IndexedDB Blob writes. The
// Chromium run covers PDF bytes, image bytes, and links in the same migration.
const withFiles = engine !== 'webkit' || process.env.WORKCALC_WEBKIT_BLOBS === '1';
const [baseline, release, oldVersion, newVersion] = process.argv.slice(2);
assert.ok(newVersion, 'Usage: node tests/browser-update.cjs old-dist/ new-dist/ old-version new-version');
const priorDiagram = ['2.7.0', '2.8.0', '2.8.1', '2.8.2', '2.9.0', '2.9.1'].includes(oldVersion) ? {
  kind:'diagram',title:'Upgrade diagram',
  elements:[{kind:'rect',x:0,y:0,width:{ref:'W'},height:20}],
} : undefined;
const priorRow = ['2.8.0', '2.8.1', '2.8.2', '2.9.0', '2.9.1'].includes(oldVersion) ? {
  kind:'row',gap:12,items:[{item:{kind:'input',ref:'W'}},{item:{kind:'text',text:'Upgrade row'}}],
} : undefined;
(async () => {
  const legacyHTML = '<h1>Upgrade HTML</h1><output></output><script>WorkCalc.load().then(values=>document.querySelector("output").textContent=values.width);</script>';
  let directory = baseline;
  let offlineAtOrigin = false;
  const mime = {js:'text/javascript',mjs:'text/javascript',html:'text/html',css:'text/css',json:'application/json',png:'image/png',webmanifest:'application/manifest+json',wasm:'application/wasm'};
  const server = http.createServer(async (req,res) => {
    if (offlineAtOrigin) return res.writeHead(503).end();
    const path = new URL(req.url,'http://localhost').pathname.replace(/^\/WorkCalc\//,'') || 'index.html';
    try {const bytes=await fs.readFile(directory + path); res.writeHead(200,{'Content-Type':mime[path.split('.').at(-1)]||'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);}
    catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await playwright[engine].launch(engine === 'chromium' ? {executablePath:process.env.SHOPDRAW_CHROMIUM} : {});
    const context = await browser.newContext({ ...playwright.devices['iPhone 13'] });
    const page = await context.newPage();
    page.setDefaultTimeout(75000);
    const url = `http://127.0.0.1:${server.address().port}/WorkCalc/`;
    await page.goto(url);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    assert.equal(await page.evaluate(async () => (await (await fetch('./version.json')).json()).version),oldVersion);
    const legacyImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=";
    const before = await page.evaluate(async ({ image, withFiles, priorDiagram, priorRow, legacyHTML }) => {
      const s=await import('./storage.js');
      const db=await s.openLibrary();
      await s.createFolder(db,null,'Upgrade folder');
      const [folder]=await s.listEntries(db);
      let pdf;
      if (withFiles) {
        await s.importPDFs(db,folder.id,[new File(['%PDF-1.7\nUpgrade PDF'],'Upgrade.pdf',{type:'application/pdf'})]);
        pdf=(await s.listEntries(db)).find(e=>e.kind==='pdf').id;
      }
      const layout = [];
      if (withFiles) layout.push({kind:'image',alt:'Схема',data:image});
      if (priorDiagram) layout.push(priorDiagram);
      if (priorRow) layout.push(priorRow);
      const definition = {name:'Upgrade calculator',parameters:[{id:'W',label:'Width',default:10}],constants:[],tables:[],
        formulas:[],results:[{id:'output',ref:'W',label:'Output'}], ...(layout.length && {layout})};
      const [calc]=await s.saveCalculators(db,[definition],undefined,{parentId:folder.id,...(pdf ? {pdfId:pdf} : {})});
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
      let html;
      if (s.saveHTMLCalculator) {
        html = await s.saveHTMLCalculator(db, folder.id, "Upgrade HTML", legacyHTML);
        await s.saveHTMLCalculatorValues(db, html, { width: 713 });
      }
      db.close();
      return {calc,note,folder:folder.id,...(pdf ? {pdf} : {}),...(html ? {html} : {})};
    }, { image: legacyImage, withFiles, priorDiagram, priorRow, legacyHTML });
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
      if (!['2.6.1', '2.7.0', '2.8.0'].includes(oldVersion)) {
        await page.evaluate(async () => { const registration = await navigator.serviceWorker.getRegistration(); await registration.update(); });
      }
      // These migrations must be detected during ordinary use, without a
      // forced update, a new installation or a different browser data profile.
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
      let files;
      if (ids.pdf) {
        const [image] = (await s.readCalculatorImages(db,record)).values();
        files = {
          pdf:await (await s.readPDF(db,ids.pdf)).text(),
          image:btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer()))),
          links:[...(await s.documentLinks(db,ids.pdf)).linked],
        };
      }
      return {
        name:db.name, version:db.version, ids:entry.map(e=>e.id),
        parents:entry.map(({ id, parentId }) => [id, parentId]),
        note:(await s.readNote(db,ids.note)).children[0].children[0],
        calc:record.definition.parameters[0].default,
        diagram:record.definition.layout?.find(item=>item.kind==='diagram'),
        row:record.definition.layout?.find(item=>item.kind==='row'),
        files,
        html: ids.html ? await s.readHTMLCalculator(db,ids.html) : undefined,
      };
    },before);
    assert.deepEqual(new Set(after.ids),new Set(Object.values(before)));
    if (before.pdf) assert.equal(new Map(after.parents).get(before.pdf), before.folder);
    assert.equal(new Map(after.parents).get(before.calc), before.folder);
    assert.equal(new Map(after.parents).get(before.note), before.folder);
    if (before.html) assert.equal(new Map(after.parents).get(before.html), before.folder);
    assert.deepEqual({...after,ids:[],parents:[]},{name:'shopdraw',version:Number(newVersion.split('.')[1]) >= 9 ? 9 : 8,ids:[],parents:[],
      note:'Upgrade note',calc:17.5,diagram:priorDiagram,row:priorRow,
      html: before.html ? { source:legacyHTML, values:{width:713} } : undefined,
      files:withFiles ? {
        pdf:'%PDF-1.7\nUpgrade PDF',image:legacyImage.split(",")[1],links:[before.calc],
      } : undefined});
    if (engine === 'webkit') {
      offlineAtOrigin = true;
      assert.equal((await next.reload()).status(), 200);
    } else {
      await context.setOffline(true);
      assert.equal((await next.reload()).fromServiceWorker(),true);
    }
    await next.getByRole('button',{name:'Upgrade folder'}).waitFor();
    if (before.html) {
      await next.getByRole("button",{name:"Upgrade folder",exact:true}).click();
      await next.getByRole("button",{name:"Upgrade HTML",exact:true}).click();
      await next.locator("#html-dialog").frameLocator("iframe").getByText("713",{exact:true}).waitFor();
    }
    console.log(`${engine}: ${oldVersion} → ${newVersion}, cache activation, IndexedDB data and offline reload verified.`);
  } finally {await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
