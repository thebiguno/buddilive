// Screenshot helper for Buddi Live theming work. Drives the installed Chrome
// via puppeteer-core. Usage:
//   node shot.mjs <outfile> [theme] [size] [--steps=<json>] [--fresh]
// Steps is a JSON array like [{"click":"My Budget"},{"sleep":500},{"key":"Escape"}]
// applied after the theme reload; "click" presses the first visible button /
// menuitem / link whose trimmed text starts with the given text, "clickTitle"
// presses the last visible element with that title attribute (for icon-only
// buttons such as the help circles), and "clickSel" presses a point inside the
// nth element matching a CSS selector: "at": "center" (default), "sample" (first
// point whose elementFromPoint hit is inside the element, for irregular shapes
// like pie sectors), or {fx, fy} fractions of its bbox. "eval" evaluates a JS
// expression in the page and prints the result (diagnostics).
// Logs in with the shared test account, waits for the app, optionally sets
// localStorage view settings + reload, then captures the current view.
// A persistent profile keeps the cookie-consent decision across runs.
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const outFile = args[0] || '/tmp/buddi-shot.png';
const theme = args[1] && !args[1].startsWith('--') ? args[1] : undefined;
const size = args[2] && !args[2].startsWith('--') ? args[2] : undefined;
const stepsArg = args.find(a => a.startsWith('--steps='));
const steps = stepsArg ? JSON.parse(stepsArg.slice('--steps='.length)) : [];
const freshLogin = args.includes('--fresh');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  userDataDir: '/tmp/buddi-chrome-profile',
  defaultViewport: { width: 1440, height: 900 },
});

try {
  const page = await browser.newPage();
  // The built CSS has a fixed URL (assets/index.css); bypass HTTP caching so
  // a fresh build is always picked up.
  await page.setCacheEnabled(false);

  if (freshLogin) {
    for (const c of await page.cookies()) {
      await page.deleteCookie(c);
    }
  }

  const clickIf = async (matcher) => page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const btn = [...document.querySelectorAll('button')].find(el => re.test((el.textContent || '').trim()));
    if (btn) { btn.click(); return true; }
    return false;
  }, matcher);

  // Navigate until we see either the login inputs or the app root.
  let ready = false;
  for (let i = 0; i < 6 && !ready; i++) {
    await page.goto('http://localhost:8686/buddilive/', { waitUntil: 'networkidle2' }).catch(() => {});
    await clickIf('^yes$'); // cookie consent, if shown
    for (let j = 0; j < 6 && !ready; j++) {
      await sleep(1000);
      ready = await page.evaluate(() =>
        !!document.getElementById('root') || !!document.querySelector('input[type="password"]'));
    }
  }
  if (!ready) {
    throw new Error('Could not reach login form or app');
  }

  // Log in if the login form is showing.
  if (!(await page.evaluate(() => !!document.getElementById('root')))) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await page.evaluate(() => !!document.getElementById('root'))) { break; }
      try {
        // The User ID input has no type attribute; select inputs by DOM type.
        await page.waitForFunction(() => [...document.querySelectorAll('input')].some(i => i.type === 'text'), { timeout: 5000 });
        await page.evaluate(() => { [...document.querySelectorAll('input')].find(i => i.type === 'text').focus(); });
        await page.keyboard.type('buddilive-ai-test@digitalcave.ca', { delay: 5 });
        await page.evaluate(() => { document.querySelector('input[type="password"]').focus(); });
        await page.keyboard.type(process.env.BUDDI_TEST_PASSWORD, { delay: 5 });
        await page.keyboard.press('Enter'); // the form submits on Enter (onKeyDown)
      }
      catch (e) { /* page may have reloaded; retry */ }
      await sleep(2000);
    }
  }
  if (!(await page.evaluate(() => !!document.getElementById('root')))) {
    await page.screenshot({ path: '/tmp/buddi-login-fail.png' });
    const text = await page.evaluate(() => document.body.innerText.slice(0, 400));
    throw new Error('Login failed. Body text: ' + text);
  }
  await page.waitForNetworkIdle().catch(() => {});
  await sleep(1000);

  // Apply theme/size via the app's own localStorage keys, then reload so the
  // pre-paint bootstrap script runs with them.
  if (theme || size) {
    await page.evaluate((t, s) => {
      if (t) { localStorage.setItem('buddilive.theme', t); }
      if (s) { localStorage.setItem('buddilive.size', s); }
    }, theme || null, size || null);
    await page.reload({ waitUntil: 'networkidle2' });
  }

  await sleep(800);

  // Apply navigation steps (menu clicks etc.) after the theme is in place.
  for (const step of steps) {
    if (step.sleep) {
      await sleep(step.sleep);
    }
    else if (step.key) {
      await page.keyboard.press(step.key);
    }
    else if (step.click) {
      const clicked = await page.evaluate((text) => {
        const re = new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const els = [...document.querySelectorAll('button, [role="menuitem"], a, div, span, li')]
          .filter(e => re.test((e.textContent || '').trim()) && e.offsetParent !== null);
        const el = els[els.length - 1]; // deepest match wins over ancestors
        if (el) { el.click(); return true; }
        return false;
      }, step.click);
      if (!clicked) {
        throw new Error('No clickable element found for step: ' + step.click);
      }
      await sleep(step.wait || 700);
    }
    else if (step.clickTitle) {
      // For icon-only buttons (the help circles), which have no text to match.
      const clicked = await page.evaluate((title) => {
        const els = [...document.querySelectorAll(`[title="${title}"]`)]
          .filter(e => e.offsetParent !== null);
        const el = els[els.length - 1]; // topmost (later in DOM) match wins
        if (el) { el.click(); return true; }
        return false;
      }, step.clickTitle);
      if (!clicked) {
        throw new Error('No element found with title: ' + step.clickTitle);
      }
      await sleep(step.wait || 700);
    }
    else if (step.clickSel) {
      // Click a point inside an element selected by CSS. "at": "center" (default),
      // "sample" scans the bbox with elementFromPoint for an inside hit, or
      // {fx, fy} fractions of the bbox (0..1).
      const pt = await page.evaluate((sel, nth, at) => {
        const els = [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null || e.ownerSVGElement);
        const el = els[nth || 0];
        if (!el) { return null; }
        const r = el.getBoundingClientRect();
        if (at === 'sample') {
          for (let fy = 0.05; fy <= 0.95; fy += 0.05) {
            for (let fx = 0.05; fx <= 0.95; fx += 0.05) {
              const x = r.left + r.width * fx, y = r.top + r.height * fy;
              const hit = document.elementFromPoint(x, y);
              if (hit && (hit === el || (el.contains && el.contains(hit)))) { return { x, y }; }
            }
          }
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        if (at && typeof at === 'object') {
          return { x: r.left + r.width * at.fx, y: r.top + r.height * at.fy };
        }
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, step.clickSel, step.nth, step.at);
      if (!pt) {
        throw new Error('clickSel: no visible element for selector ' + step.clickSel + ' nth ' + (step.nth || 0));
      }
      await page.mouse.click(pt.x, pt.y);
      await sleep(step.wait || 700);
    }
    else if (step.eval) {
      const result = await page.evaluate(step.eval);
      console.log('eval:', JSON.stringify(result));
    }
  }

  await sleep(800);
  await page.screenshot({ path: outFile });
  console.log('saved', outFile);
}
finally {
  await browser.close();
}