import { readFile, writeFile } from 'node:fs/promises';
const p = 'dist/index.html';
let html = await readFile(p, 'utf8');
const before = html;
html = html.replace(/<script type="module"[^>]*src="\.\/(app\.js)"[^>]*><\/script>/g, '<script defer src="./$1"></script>');
if (html === before) console.warn('postbuild: module script tag not found, html unchanged');
await writeFile(p, html);
console.log('postbuild ok:', (html.match(/<script[^>]*>/g) || []).join(' '));
