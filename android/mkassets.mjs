import { readFile, writeFile, copyFile } from 'node:fs/promises';
const dist='/downloads/static/dist', out='/downloads/android/proj/assets';
let html=await readFile(dist+'/index.html','utf8');
// the build tag in the HUD follows the manifest, so it can never drift from the real versionCode
import fs2 from 'node:fs';
const mf = fs2.readFileSync('/downloads/android/proj/AndroidManifest.xml', 'utf8');
const vc = (mf.match(/android:versionCode="(\d+)"/) || [])[1] || '0';
// the boot script keeps BUILD inside its own function, so publish it for the app bundle too
html=html.replace(/var BUILD = 'SYQ-\d+';/, () => "var BUILD = 'SYQ-" + vc + "'; window.BUILD = BUILD;");
html=html.replace(/ crossorigin/g,'');
html=html.replace(/<link rel="(manifest|apple-touch-icon)"[^>]*>/g,'');
html=html.replace(/<meta name="apple-mobile-web-app[^>]*>/g,'');
await writeFile(out+'/index.html',html);
await copyFile(dist+'/app.js', out+'/app.js');
await copyFile(dist+'/app.css', out+'/app.css');
console.log('assets html bytes', html.length);
