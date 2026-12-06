// Rendered-page checks for Buddi Live. jsdom has no layout engine and no real
// computed styles, so layout and theme questions are answered by measuring the
// actual page in Chrome.
//
// Checks:
//   1. The account/transaction splitter is a dark surface in dark mode (and stays
//      light in light mode) - it used to be a glaring white stripe in dark mode.
//   2. The Preferences dialog contains its controls (nothing overflows the dialog).
//
// Usage:
//   npm run test:layout      (or: node layout-check.mjs from scripts/screenshot)
// Requires the app to be running on localhost:8686 and BUDDI_TEST_PASSWORD to be set.
// Exits non-zero on failure.
import puppeteer from 'puppeteer-core';

const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  userDataDir: '/tmp/buddi-chrome-profile',
  defaultViewport: { width: 1440, height: 900 },
});

const failures = [];
function check(name, ok, detail) {
  if (ok) {
    console.log(`  ok   ${name}${detail ? ` (${detail})` : ''}`);
  }
  else {
    console.log(`  FAIL ${name}${detail ? ` (${detail})` : ''}`);
    failures.push(name);
  }
}

try {
  const page = await browser.newPage();
  await page.setCacheEnabled(false);

  // Log in (the login form is server-rendered; the User ID input has no type
  // attribute, so select inputs by DOM type, never by CSS attribute selector).
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto('http://localhost:8686/buddilive/', { waitUntil: 'networkidle2' }).catch(() => {});
    await page.evaluate(() => {
      const yes = [...document.querySelectorAll('button')].find(el => /^yes$/i.test((el.textContent || '').trim()));
      if (yes) { yes.click(); }
    });
    await sleep(1000);
    if (await page.evaluate(() => !!document.getElementById('root'))) { break; }
    const hasForm = await page.evaluate(() => [...document.querySelectorAll('input')].some(i => i.type === 'text'));
    if (hasForm) {
      await page.evaluate(() => { [...document.querySelectorAll('input')].find(i => i.type === 'text').focus(); });
      await page.keyboard.type('buddilive-ai-test@digitalcave.ca', { delay: 5 });
      await page.evaluate(() => { document.querySelector('input[type="password"]').focus(); });
      await page.keyboard.type(process.env.BUDDI_TEST_PASSWORD, { delay: 5 });
      await page.keyboard.press('Enter');
    }
    await sleep(2000);
  }
  if (!(await page.evaluate(() => !!document.getElementById('root')))) {
    throw new Error('Login failed; is the app running and BUDDI_TEST_PASSWORD set?');
  }
  await page.waitForNetworkIdle().catch(() => {});

  const originalTheme = await page.evaluate(() => localStorage.getItem('buddilive.theme'));

  const setTheme = async (theme) => {
    await page.evaluate((t) => {
      if (t) { localStorage.setItem('buddilive.theme', t); }
      else { localStorage.removeItem('buddilive.theme'); }
    }, theme);
    // The pre-paint bootstrap reads the theme from localStorage on load.
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => !!document.getElementById('root'), { timeout: 15000 });
    await sleep(800);
  };

  // Relative luminance of the splitter, as actually computed by Chrome.
  const measureDivider = () => page.evaluate(() => {
    const dividers = [...document.querySelectorAll('.cursor-col-resize')];
    if (dividers.length !== 1) {
      return { error: `expected exactly 1 splitter, found ${dividers.length}` };
    }
    const el = dividers[0];
    const bg = getComputedStyle(el).backgroundColor;
    const rect = el.getBoundingClientRect();
    // Tailwind v4 reports colours as oklch(), and canvas fillStyle serializes it
    // back unchanged, so the only reliable way to get sRGB is to paint a pixel
    // and read it back.
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1, 1);
    const pixel = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const rgb = pixel;
    const normalized = `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;
    if (rgb.length !== 3 || rgb.some(v => Number.isNaN(v))) {
      return { error: `could not resolve the splitter colour from ${bg}` };
    }
    // WCAG relative luminance.
    const channel = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const luminance = 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    const theme = document.documentElement.getAttribute('data-theme') || '(unset)';
    return { bg, normalized, rgb, luminance, width: rect.width, height: rect.height, theme };
  });

  console.log('Splitter (account list / transaction view) colour:');
  await setTheme('light');
  const light = await measureDivider();
  console.log(`  light  theme=${light.theme} background=${light.bg} -> ${light.normalized} luminance=${light.luminance.toFixed(3)} size=${light.width.toFixed(2)}x${light.height.toFixed(0)}`);
  await setTheme('dark');
  const dark = await measureDivider();
  console.log(`  dark   theme=${dark.theme} background=${dark.bg} -> ${dark.normalized} luminance=${dark.luminance.toFixed(3)} size=${dark.width.toFixed(2)}x${dark.height.toFixed(0)}`);

  // In dark mode the splitter must be a dark surface, not a bright stripe, but it
  // still has to be visible against the #1e1e1e base and the #262626 panels.
  check('splitter is dark in dark mode', dark.luminance <= 0.20,
    `luminance ${dark.luminance.toFixed(3)} (${dark.bg}); a bright stripe is >= 0.6`);
  const panelChannelSpread = Math.max(...dark.rgb.map((c, i) => Math.abs(c - [0x26, 0x26, 0x26][i])));
  const baseChannelSpread = Math.max(...dark.rgb.map((c, i) => Math.abs(c - [0x1e, 0x1e, 0x1e][i])));
  check('splitter is still visible against the dark background',
    Math.max(panelChannelSpread, baseChannelSpread) >= 8,
    `closest to the panel/base by ${Math.max(panelChannelSpread, baseChannelSpread)}/255`);
  check('splitter is unchanged in light mode', light.luminance > 0.6,
    `luminance ${light.luminance.toFixed(3)} (${light.bg})`);

  await page.screenshot({ path: '/tmp/buddi-layout-check.png' });
  console.log('  screenshot        /tmp/buddi-layout-check.png (dark mode)');

  // Put the theme back the way it was before opening the dialog checks.
  await setTheme(originalTheme);

  // ---------------------------------------------------------------- Preferences
  const clickText = async (text) => {
    const clicked = await page.evaluate((t) => {
      const re = new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const els = [...document.querySelectorAll('button, [role="menuitem"], a, div, span, li')]
        .filter(e => re.test((e.textContent || '').trim()) && e.offsetParent !== null);
      const el = els[els.length - 1];
      if (el) { el.click(); return true; }
      return false;
    }, text);
    if (!clicked) { throw new Error(`No clickable element found for: ${text}`); }
    await sleep(700);
  };
  await clickText('System');
  await clickText('Preferences');
  await page.waitForSelector('[role="dialog"] select', { timeout: 10000 });
  await sleep(500);

  const measure = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const dialogRect = dialog.getBoundingClientRect();

    // A "row" is the element which holds both the field label and its control.
    const rowOf = (el) => {
      let node = el;
      while (node && node.parentElement) {
        node = node.parentElement;
        if (node.querySelector(':scope > label')) { return node; }
      }
      return null;
    };
    const labelOf = (select) => {
      const row = rowOf(select);
      const label = row && row.querySelector(':scope > label');
      return label ? label.textContent.trim() : '';
    };

    const selects = [...dialog.querySelectorAll('select')];
    // The locale row is found by its label; fall back to the select with the most
    // options (the locale list is by far the longest one) if the label is not
    // spelled "Locale" in the current UI language.
    let select = selects.find(s => /locale/i.test(labelOf(s))) || null;
    const byLabel = !!select;
    if (!select) {
      select = selects.reduce((best, s) => (!best || s.options.length > best.options.length) ? s : best, null);
    }

    const row = rowOf(select);
    const help = row ? row.querySelector('button[title]') : null;
    const rect = select.getBoundingClientRect();
    const helpRect = help ? help.getBoundingClientRect() : null;

    const style = getComputedStyle(select);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const selected = select.options[select.selectedIndex];
    const overhang = (r) => Math.max(0, r.right - dialogRect.right);

    // Robustness: even the longest locale name must not push the row out of the
    // dialog. It may be clipped, but nothing may overflow.
    let longest = null;
    if (select.options.length > 0) {
      const longestOption = [...select.options].reduce(
        (a, o) => (o.textContent.trim().length > a.textContent.trim().length ? o : a), select.options[0]);
      const previous = select.value;
      select.value = longestOption.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const r = select.getBoundingClientRect();
      const helpNow = row ? row.querySelector('button[title]') : null;
      longest = {
        text: longestOption.textContent.trim(),
        width: r.width,
        overhang: overhang(r),
        helpOverhang: helpNow ? overhang(helpNow.getBoundingClientRect()) : 0,
      };
      select.value = previous;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    return {
      dialogWidth: dialogRect.width,
      rowLabel: labelOf(select),
      byLabel,
      optionCount: select.options.length,
      selectCount: selects.length,
      selectWidth: rect.width,
      selectOverhang: overhang(rect),
      helpOverhang: helpRect ? overhang(helpRect) : null,
      selectedText: selected ? selected.textContent.trim() : '',
      selectedTextRoom: ctx.measureText(selected ? selected.textContent.trim() : '').width + pad,
      selectRoom: select.clientWidth,
      longest,
    };
  });

  console.log('Preferences dialog layout:');
  console.log(`  dialog width      ${measure.dialogWidth.toFixed(0)}px`);
  console.log(`  row               "${measure.rowLabel}"${measure.byLabel ? '' : ' (matched by widest select, not label)'}`);
  console.log(`  locale select     ${measure.selectWidth.toFixed(0)}px for ${measure.optionCount} options (of ${measure.selectCount} selects)`);
  console.log(`  selected value    "${measure.selectedText}" needs ${measure.selectedTextRoom.toFixed(0)}px of ${measure.selectRoom}px`);
  if (measure.longest) {
    console.log(`  longest value     "${measure.longest.text}" needs ${measure.longest.width.toFixed(0)}px`);
  }

  if (!measure.byLabel) {
    check('the locale row was found by its label', false, 'fell back to the widest select');
  }
  check('locale select fits inside the dialog',
    measure.selectOverhang <= 2,
    `select sticks ${measure.selectOverhang.toFixed(0)}px past the dialog edge`);
  if (measure.helpOverhang !== null) {
    check('locale help button fits inside the dialog',
      measure.helpOverhang <= 2,
      `help sticks ${measure.helpOverhang.toFixed(0)}px past the dialog edge`);
  }
  check('selected locale value is fully visible',
    measure.selectedTextRoom <= measure.selectRoom,
    `needs ${measure.selectedTextRoom.toFixed(0)}px, has ${measure.selectRoom}px`);
  if (measure.longest) {
    check('longest locale value does not overflow the dialog',
      measure.longest.overhang <= 2 && measure.longest.helpOverhang <= 2,
      `"${measure.longest.text}" - select sticks ${measure.longest.overhang.toFixed(0)}px, help ${measure.longest.helpOverhang.toFixed(0)}px`);
  }

  await page.screenshot({ path: '/tmp/buddi-layout-check-prefs.png' });
  console.log('  screenshot        /tmp/buddi-layout-check-prefs.png');
}
finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nAll rendered-page checks passed.');