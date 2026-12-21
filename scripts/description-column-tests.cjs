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
    assert(await page.locator('#thDescCol').isVisible(), 'Descriptions must always remain editable');
    assert.equal(await page.locator('#btnToggleDescriptions').count(), 0, 'An export-only feature needs no toggle');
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
    const narrow = await geometry();
    assert(narrow.right < narrow.country - 50, 'The editor collapsed its description column');
    assert(narrow.height > 60 && narrow.textHeight <= narrow.inputHeight + 4, 'Long name is clipped in the editor');
    await page.locator('.page').screenshot({ path: path.join(OUTPUT, company + '-editor.png') });
    // Whitespace alone must not force a column into either exported format.
    await page.locator('#tableBody .col-desc').first().fill(' \n\t ');

    async function exportCase(mode) {
      const downloadEvent = page.waitForEvent('download');
      await page.locator('#btnExportWord').click();
      const download = await downloadEvent;
      assert.equal(await download.failure(), null);
      await download.saveAs(path.join(OUTPUT, `${company}-${mode}.docx`));
      assert(await page.locator('#thDescCol').isVisible(), 'Word export hid an editor column');
      await page.locator('#btnPrint').click();
      await page.emulateMedia({ media: 'print' });
      await frame(page);
      assert.equal(await page.locator('#thDescCol').isVisible(), mode === 'full', 'PDF column presence does not match actual descriptions');
      assert.equal(await page.locator('#itemsTable tfoot .t-tot > td').first().getAttribute('colspan'), mode === 'full' ? '6' : '5');
      const printed = await geometry();
      if (mode === 'compact') {
        assert(Math.abs(printed.right - printed.country) <= 1, 'Printed name does not reach the country column');
        assert(printed.height > 60 && printed.height * 1.3 < narrow.height, 'Printed row height did not follow the wider name column');
      }
      await page.pdf({ path: path.join(OUTPUT, `${company}-${mode}.pdf`), preferCSSPageSize: true, printBackground: true });
      await page.emulateMedia({ media: 'screen' });
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await frame(page);
      assert(await page.locator('#thDescCol').isVisible(), 'Print preview did not restore the editor');
      assert.equal(await page.locator('#itemsTable tfoot .t-tot > td').first().getAttribute('colspan'), '6');
      assert(Math.abs((await geometry()).right - narrow.right) <= 1, 'Print preview changed the editor name width');
    }

    await exportCase('compact');
    await page.locator('#tableBody .col-desc').first().fill('Особая комплектация');
    await frame(page);
    await exportCase('full');
    await page.locator('#tableBody .col-desc').first().fill('');
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'The column disappeared while its field was being edited');
    await page.locator('#tableBody .col-name').first().focus();
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'Clearing descriptions hid them in the editor');
    await page.locator('#btnAddRow').click();
    await page.locator('#tableBody .col-desc').last().fill('Удаляемые характеристики');
    await page.locator('#tableBody tr .btn-del').last().click();
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'Deleting equipment hid an editor column');
    await page.reload({ waitUntil: 'load' });
    assert(await page.locator('#thDescCol').isVisible());
    assert.deepEqual(await page.locator('#tableBody .col-name').evaluateAll(fields => fields.map(field => field.value)), names);
    assert.equal((await page.locator('#grandTotal').innerText()).replace(/\s/g, ''), '27000,00');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#btnClearForm').click();
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'Clear form hid an editor column');
    await page.locator('#tableBody tr .btn-del').first().click();
    await frame(page);
    assert(await page.locator('#thDescCol').isVisible(), 'Clearing the last position hid an editor column');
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
