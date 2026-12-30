// Render a poster to PNG at 2x: node shot.js <file.html> <out.png> <width> <height>
// Paths are relative to the current folder.
const {chromium}=require('playwright');const path=require('path');
(async()=>{const [f,o,w,h]=process.argv.slice(2);const b=await chromium.launch({args:['--allow-file-access-from-files']});
const p=await b.newPage({viewport:{width:+w,height:+h},deviceScaleFactor:2});await p.goto('file://'+path.resolve(f));
await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(400);await p.screenshot({path:path.resolve(o)});await b.close()})();
