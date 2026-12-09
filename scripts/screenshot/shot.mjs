// Screenshot helper for Buddi Live theming work. Drives the installed Chrome
// via puppeteer-core. Usage:
//   node shot.mjs <outfile> [theme] [size] [--steps=<json>] [--fresh]
// Steps is a JSON array applied after the theme reload. Supported steps:
//   {"sleep": ms}
//   {"key": "Escape"}                      - key press, puppeteer syntax (e.g. "Enter", "Control+a")
//   {"click": "My Budget", "wait": ms}     - synthetic click on the deepest visible button /
//                                            menuitem / link whose trimmed text starts with the text
//   {"clickTitle": "Help", "wait": ms}     - click on the last visible element with that title
//                                            attribute (for icon-only buttons)
//   {"clickSel": "css", "nth": 0, "at": "center"|"sample"|{"fx":0.5,"fy":0.5},
//    "button": "left"|"right", "double": true, "wait": ms}
//                                           - real mouse click inside the nth element matching the
//                                            CSS selector. "at": "center" (default) is the bbox
//                                            centre; "sample" scans the bbox with elementFromPoint
//                                            for a point inside the element (irregular shapes like
//                                            pie sectors); an {fx, fy} object is a fraction of the
//                                            bbox. "button": "right" right-clicks; "double": true
//                                            double-clicks.
//   {"clickAt": [x, y], "button": ..., "double": ..., "wait": ms}
//                                           - real mouse click at raw viewport coordinates
//   {"doubleClick": "text", "wait": ms}    - real double-click on a text-matched element
//   {"rightClick": "text", "wait": ms}     - real right-click on a text-matched element
//   {"hover": "text", "wait": ms}          - move the mouse over a text-matched element
//   {"hoverSel": "css", "nth": 0, "at": ..., "wait": ms}
//                                           - move the mouse to a point inside a CSS-matched element
//   {"type": "text", "sel": "css", "clear": true, "delay": ms, "wait": ms}
//                                           - type into the focused input; if "sel" is given, focus
//                                            that element first; "clear" replaces any existing value
//                                            (Meta+a) before typing
//   {"drag": {"from": END, "to": END, "steps": 10, "stepDelay": 20, "button": "left", "wait": ms}
//                                           - real mouse drag between two endpoints. Each END is
//                                            {"x": px, "y": px} or {"sel": "css", "nth": 0, "at": ...}
//   {"eval": "js expression"}              - evaluate in the page and print the result (diagnostics)
// --fresh drops cookies first so server-side user flags (e.g. premium) are re-read.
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

  // Viewport point inside the nth element matching a CSS selector.
  // "at": "center" (default), "sample" (scan the bbox with elementFromPoint for
  // the first hit inside the element, for irregular shapes like pie sectors),
  // or {fx, fy} fractions of the bounding box.
  const pointFor = (sel, nth = 0, at = 'center') => page.evaluate((s, n, a) => {
    const els = [...document.querySelectorAll(s)].filter(e => e.offsetParent !== null || e.ownerSVGElement);
    const el = els[n];
    if (!el) { return null; }
    const r = el.getBoundingClientRect();
    const center = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (a === 'sample') {
      for (let fy = 0.05; fy <= 0.95; fy += 0.05) {
        for (let fx = 0.05; fx <= 0.95; fx += 0.05) {
          const x = r.left + r.width * fx, y = r.top + r.height * fy;
          const hit = document.elementFromPoint(x, y);
          if (hit && (hit === el || (el.contains && el.contains(hit)))) { return { x, y }; }
        }
      }
      return center;
    }
    if (a && typeof a === 'object') {
      return { x: r.left + r.width * a.fx, y: r.top + r.height * a.fy };
    }
    return center;
  }, sel, nth, at);

  // Viewport point at the centre of the deepest visible element whose trimmed
  // text starts with `text` (same matcher as the "click" step).
  const textPoint = (text) => page.evaluate((t) => {
    const re = new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const els = [...document.querySelectorAll('button, [role="menuitem"], a, div, span, li')]
      .filter(e => re.test((e.textContent || '').trim()) && e.offsetParent !== null);
    const el = els[els.length - 1]; // deepest match wins over ancestors
    if (!el) { return null; }
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, text);

  // Resolve a drag endpoint: raw {x, y} or a CSS selector with the same "at"
  // options as clickSel.
  const resolveEnd = async (end, what) => {
    if (end && end.sel) {
      const pt = await pointFor(end.sel, end.nth || 0, end.at || 'center');
      if (!pt) {
        throw new Error(`${what}: no visible element for selector ${end.sel} nth ${end.nth || 0}`);
      }
      return pt;
    }
    if (end && typeof end.x === 'number' && typeof end.y === 'number') {
      return { x: end.x, y: end.y };
    }
    throw new Error(`${what}: endpoint needs {sel, at?} or {x, y}, got ${JSON.stringify(end)}`);
  };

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
      const pt = await pointFor(step.clickSel, step.nth || 0, step.at);
      if (!pt) {
        throw new Error('clickSel: no visible element for selector ' + step.clickSel + ' nth ' + (step.nth || 0));
      }
      await page.mouse.click(pt.x, pt.y, {
        button: step.button === 'right' ? 'right' : 'left',
        clickCount: step.double ? 2 : 1,
      });
      await sleep(step.wait || 700);
    }
    else if (step.clickAt) {
      await page.mouse.click(step.clickAt[0], step.clickAt[1], {
        button: step.button === 'right' ? 'right' : 'left',
        clickCount: step.double ? 2 : 1,
      });
      await sleep(step.wait || 700);
    }
    else if (step.doubleClick || step.rightClick) {
      const text = step.doubleClick || step.rightClick;
      const pt = await textPoint(text);
      if (!pt) {
        throw new Error(`No element found for step: ${text}`);
      }
      await page.mouse.click(pt.x, pt.y, step.doubleClick ? { clickCount: 2 } : { button: 'right' });
      await sleep(step.wait || 700);
    }
    else if (step.hover || step.hoverSel) {
      const pt = step.hoverSel
        ? await pointFor(step.hoverSel, step.nth || 0, step.at)
        : await textPoint(step.hover);
      if (!pt) {
        throw new Error('hover: no element found for ' + (step.hoverSel || step.hover));
      }
      await page.mouse.move(pt.x, pt.y);
      await sleep(step.wait || 700);
    }
    else if (step.type !== undefined) {
      // Type into the focused input. "sel" focuses an element first; "clear"
      // replaces any existing value (Meta+a is macOS select-all in inputs).
      if (step.sel) {
        const focused = await page.evaluate((s) => {
          const el = document.querySelector(s);
          if (!el) { return false; }
          el.focus();
          return true;
        }, step.sel);
        if (!focused) {
          throw new Error('type: no element for selector ' + step.sel);
        }
      }
      if (step.clear) {
        await page.keyboard.down('Meta');
        await page.keyboard.press('a');
        await page.keyboard.up('Meta');
      }
      await page.keyboard.type(step.type, { delay: step.delay || 5 });
      await sleep(step.wait || 300);
    }
    else if (step.drag) {
      const from = await resolveEnd(step.drag.from, 'drag.from');
      const to = await resolveEnd(step.drag.to, 'drag.to');
      await page.mouse.move(from.x, from.y);
      await page.mouse.down({ button: step.drag.button === 'right' ? 'right' : 'left' });
      const n = step.drag.steps || 10;
      for (let i = 1; i <= n; i++) {
        await page.mouse.move(
          from.x + (to.x - from.x) * i / n,
          from.y + (to.y - from.y) * i / n);
        await sleep(step.drag.stepDelay || 20);
      }
      await page.mouse.up({ button: step.drag.button === 'right' ? 'right' : 'left' });
      await sleep(step.wait || 500);
    }
    else if (step.eval) {
      const result = await page.evaluate(step.eval);
      console.log('eval:', JSON.stringify(result));
    }
    else {
      throw new Error('Unknown step: ' + JSON.stringify(step));
    }
  }

  await sleep(800);
  await page.screenshot({ path: outFile });
  console.log('saved', outFile);
}
finally {
  await browser.close();
}