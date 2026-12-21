// Opt-in editor/real-export coverage for specifications with and without descriptions.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.join(ROOT, 'artifacts', 'description-columns');
const vendors = [
  [/docx@8\.5\.0/, 'docx/build/index.umd.js'],
  [/FileSaver\.js/, 'file-saver/dist/FileSaver.min.js'],
  [/jszip@3\.10\.1/, 'jszip/dist/jszip.min.js']
];
const frame = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function checkCompany(browser, url, company) {
  const context = await browser.newContext({ locale: 'ru-RU', acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**/*', route => {
    const entry = vendors.find(([pattern]) => pattern.test(route.request().url()));
    return entry ? route.fulfill({ path: path.join(ROOT, 'node_modules', entry[1]), contentType: 'application/javascript' }) : route.abort();
  });
  await page.addInitScript(() => { window.print = () => {}; });
  try {
    assert((await page.goto(url, { waitUntil: 'load' })).ok());
    await page.locator('#companySelect').selectOption(company);
    assert.equal(await page.locator('#thDescCol').isVisible(), false, 'Empty descriptions must start hidden');
    const names = [];
    for (let index = 0; index < 4; index++) {
      if (index) await page.locator('#btnAddRow').click();
      const row = page.locator('#tableBody tr').last();
      const name = `NAME-${company}-${index + 1} ` +
        'Компьютер в комплекте с монитором, клавиатурой, мышью и кабелями подключения. '.repeat(8) +
        `\nEND-${company}-${index + 1}`;
      names.push(name);
      await row.locator('.col-name').fill(name);
      await row.locator('.col-country').fill('Россия');
      await row.locator('.col-qty').fill(index ? '1' : '2');
      await row.locator('.col-price').fill(index ? '1000' : '12000');
    }
    await page.locator('#tableBody .col-name').first().focus();
    await frame(page);
    const geometry = () => page.locator('#tableBody tr').first().evaluate(row => {
      const input = row.querySelector('.col-name');
      const name = input.closest('td').getBoundingClientRect();
      const country = row.querySelector('.col-country').closest('td').getBoundingClientRect();
      return { right: name.right, country: country.left, height: name.height,
        inputHeight: input.clientHeight, textHeight: input.scrollHeight };
    });
    const wide = await geometry();
    assert(Math.abs(wide.right - wide.country) <= 1, 'Name does not extend to the country column');
    assert(wide.height > 60 && wide.textHeight <= wide.inputHeight + 4, 'Long name is clipped in its growing row');
    await page.locator('.page').screenshot({ path: path.join(OUTPUT, company + '-compact-web.png') });
    await page.locator('#btnToggleDescriptions').click();
    assert(await page.locator('#thDescCol').isVisible());
    await frame(page);
    assert((await geometry()).height > wide.height * 1.3, 'Name height did not follow the narrower column');
    // Whitespace alone must not force a column into either exported format.
    await page.locator('#tableBody .col-desc').first().fill(' \n\t ');

    async function exportCase(mode) {
      const downloadEvent = page.waitForEvent('download');
      await page.locator('#btnExportWord').click();
      const download = await downloadEvent;
      assert.equal(await download.failure(), null);
      await download.saveAs(path.join(OUTPUT, `${company}-${mode}.docx`));
      await page.locator('#btnPrint').click();
      await page.emulateMedia({ media: 'print' });
      await frame(page);
      assert.equal(await page.locator('#thDescCol').isVisible(), mode === 'full');
      assert.equal(await page.locator('#itemsTable tfoot .t-tot > td').first().getAttribute('colspan'), mode === 'full' ? '6' : '5');
      await page.pdf({ path: path.join(OUTPUT, `${company}-${mode}.pdf`), preferCSSPageSize: true, printBackground: true });
      await page.emulateMedia({ media: 'screen' });
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await frame(page);
    }

    await exportCase('compact');
    assert(await page.locator('#thDescCol').isVisible(), 'Printing lost the explicitly opened editor');
    await page.locator('#tableBody .col-desc').first().fill('Особая комплектация');
    await frame(page);
    assert.equal(await page.locator('#btnToggleDescriptions').isVisible(), false);
    await exportCase('full');
    await page.locator('#tableBody .col-desc').first().fill('');
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'The column disappeared while its field was being edited');
    await page.locator('#tableBody .col-name').first().focus();
    await frame(page);
    assert.equal(await page.locator('#thDescCol').isVisible(), false);
    await page.locator('#btnAddRow').click();
    await page.locator('#btnToggleDescriptions').click();
    await page.locator('#tableBody .col-desc').last().fill('Удаляемые характеристики');
    await page.locator('#tableBody tr .btn-del').last().click();
    await frame(page);
    assert.equal(await page.locator('#thDescCol').isVisible(), false, 'Deleting the only described row did not collapse the column');
    await page.reload({ waitUntil: 'load' });
    assert.equal(await page.locator('#thDescCol').isVisible(), false);
    assert.deepEqual(await page.locator('#tableBody .col-name').evaluateAll(fields => fields.map(field => field.value)), names);
    assert.equal((await page.locator('#grandTotal').innerText()).replace(/\s/g, ''), '27000,00');
    await page.locator('#btnToggleDescriptions').click();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#btnClearForm').click();
    await frame(page);
    assert.equal(await page.locator('#thDescCol').isVisible(), false, 'Clear form kept the empty editor open');
    await page.locator('#btnToggleDescriptions').click();
    await page.locator('#tableBody tr .btn-del').first().click();
    await frame(page);
    assert.equal(await page.locator('#thDescCol').isVisible(), false, 'Clearing the last position kept the empty editor open');
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(OUTPUT, company + '-expected.json'), JSON.stringify({ company, names }));
    console.log('PASS description columns: ' + company + ' (editor, compact/full Word/PDF, deletion and reload)');
  } finally { await context.close(); }
}

(async () => {
  fs.mkdirSync(OUTPUT, { recursive: true });
  const server = http.createServer((request, response) => {
    const file = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
    if (!/^(?:index\.html|app\.js|style\.css|[\w-]+\.webp)$/.test(file)) return response.writeHead(404).end();
    response.setHeader('content-type', file.endsWith('.html') ? 'text/html; charset=utf-8' :
      file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'application/javascript' : 'image/webp');
    fs.readFile(path.join(ROOT, file), (error, bytes) => error ? response.writeHead(404).end() : response.end(bytes));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
      await checkCompany(browser, 'http://127.0.0.1:' + server.address().port, company);
    }
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
