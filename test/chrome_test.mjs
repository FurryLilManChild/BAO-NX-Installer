// bao-nx-installer (2026-12-22): test/browser.html in a headless Chrome over its debugging port, with a scratch profile;
// --stop-at=<percent> closes the browser there (a closed tab), and a second run with the same profile must go on from it.
//   node test/chrome_test.mjs <chrome.exe> <profile folder> <page address> [--stop-at=40] [--minutes=9]
import { spawn } from 'node:child_process';
const [exe, profile, url] = process.argv.slice(2);
const opt = (k, d) => Number(process.argv.find((x) => x.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const stopAt = opt('stop-at', 101), end = Date.now() + opt('minutes', 9) * 60000, port = opt('port', 9333);
const chrome = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run',
  '--disable-extensions', url], { stdio: 'ignore' });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
let page;
while (!page) {
  await wait(300);
  try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.url === url); } catch { /* not up yet */ }
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener('open', ok, { once: true }));
let id = 0;
const waiting = new Map();
ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result); });
const call = (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
const read = async () => JSON.parse((await call('Runtime.evaluate', { returnByValue: true, expression:
  "JSON.stringify([document.title, document.getElementById('bar')?.value ?? 0, document.getElementById('log')?.innerText ?? ''])" }))
  .result.value);
let said = 0, code = 2;
while (Date.now() < end) {
  const [title, at, text] = await read();
  const lines = text.split('\n').filter(Boolean);
  for (; said < lines.length; ++said) console.log(lines[said]);
  if (title === 'DONE' || title === 'FAILED') { code = title === 'DONE' ? 0 : 1; break; }
  if (at * 100 >= stopAt) { console.log(`closed at ${(at * 100).toFixed(0)} %`); code = 0; break; }
  await wait(500);
}
await Promise.race([call('Browser.close'), wait(3000)]);
await wait(500);
chrome.kill();
process.exit(code);
