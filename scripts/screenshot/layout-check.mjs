// Layout check for the Preferences dialog. Measures the real rendered layout in
// Chrome (jsdom has no layout engine, so a vitest test cannot catch overflow) and
// fails when a control sticks out of the dialog.
//
// Usage:
//   npm run test:layout      (or: node layout-check.mjs from scripts/screenshot)
// Requires the app to be running on localhost:8686 and BUDDI_TEST_PASSWORD to be set.
// Exits non-zero on failure, and writes /tmp/buddi-layout-check.png.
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

  // Open System -> Preferences.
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
    let byLabel = !!select;
    if (!select) {
      select = selects.reduce((best, s) => (!best || s.options.length > best.options.length) ? s : best, null);
    }

    const row = rowOf(select);
    const help = row ? row.querySelector('button[title]') : null;
    const rect = select.getBoundingClientRect();
    const helpRect = help ? help.getBoundingClientRect() : null;

    // How much room the option text needs, measured with the select's own font.
    const style = getComputedStyle(select);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const texts = [...select.options].map(o => o.textContent.trim());
    const selected = select.options[select.selectedIndex];
    const longestText = texts.reduce((a, b) => (b.length > a.length ? b : a), '');

    const overhang = (r) => Math.max(0, r.right - dialogRect.right);

    // Robustness: even the longest locale name must not push the row out of the
    // dialog. It may be clipped, but nothing may overflow.
    let longest;
    if (select.options.length > 0) {
      const longestOption = [...select.options].reduce(
        (a, o) => (o.textContent.trim().length > a.textContent.trim().length ? o : a), select.options[0]);
      const previous = select.value;
      select.value = longestOption.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const r = select.getBoundingClientRect();
      longest = {
        text: longestOption.textContent.trim(),
        width: r.width,
        overhang: overhang(r),
        helpOverhang: helpRect ? Math.max(0, (row.querySelector('button[title]') || help).getBoundingClientRect().right - dialogRect.right) : 0,
      };
      select.value = previous;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    return {
      dialogWidth: dialogRect.width,
      rowLabel: labelOf(select),
      foundByLabel: byLabel,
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
  console.log(`  row               "${measure.rowLabel}"${measure.foundByLabel ? '' : ' (matched by widest select, not label)'}`);
  console.log(`  locale select     ${measure.selectWidth.toFixed(0)}px for ${measure.optionCount} options (of ${measure.selectCount} selects)`);
  console.log(`  selected value    "${measure.selectedText}" needs ${measure.selectedTextRoom.toFixed(0)}px of ${measure.selectRoom}px`);
  if (measure.longest) {
    console.log(`  longest value     "${measure.longest.text}" needs ${(measure.longest.width).toFixed(0)}px`);
  }

  if (!measure.foundByLabel) {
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

  await page.screenshot({ path: '/tmp/buddi-layout-check.png' });
  console.log('  screenshot        /tmp/buddi-layout-check.png');
}
finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} layout check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nAll layout checks passed.');