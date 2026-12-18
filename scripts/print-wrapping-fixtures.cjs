// Opt-in PDF regression: single-line editors must print as complete flowing text.
'use strict';
const assert = require('node:assert/strict');

const LABEL = 'Срок действия коммерческого предложения';
const VALUE = 'Предложение действительно в течение тридцати календарных дней с даты его составления.\nПродление срока согласовывается с заказчиком.';

async function prepareWrapping(page, company) {
  const rows = page.locator('#tableBody tr');
  await rows.nth(0).locator('.col-country').fill('Южная Корея');
  await rows.nth(1).locator('.col-country').fill('Соединённые Штаты Америки');
  await rows.locator('.col-desc').evaluateAll(fields => fields.forEach(field => {
    field.value = 'Комплект поставки';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }));
  await page.locator(company === 'ip-glazyrin' ? '#btnAddCondIp3' : '#btnAddCondRow').click();
  const condition = page.locator(company === 'ooo'
    ? '#condOooTbody .custom-cond-row' : '#condIpCustomList .ip-custom-cond-row').last();
  await condition.locator(company === 'ooo' ? '.cond-lbl-input' : '.ip-cond-lbl-input').fill(LABEL);
  await condition.locator(company === 'ooo' ? '.cond-val'
    : company === 'ip' ? '.ip-cond-value-editor' : '.ip-cond-val-input').fill(VALUE);
  await page.reload({ waitUntil: 'load' });
  assert.equal(await page.locator('#companySelect').inputValue(), company);
  assert.equal(await rows.nth(0).locator('.col-country').inputValue(), 'Южная Корея');
  assert.equal(await condition.locator(company === 'ooo' ? '.cond-lbl-input' : '.ip-cond-lbl-input').inputValue(), LABEL);
  // The legacy print default must be reflected even without an intervening input event.
  await rows.nth(2).locator('.col-country').evaluate(field => { field.value = ''; });
}

async function assertWrapping(page, company) {
  const countries = await page.locator('#tableBody .col-country').evaluateAll(fields => fields.slice(0, 3).map(field => {
    const text = field.nextElementSibling;
    const cell = field.closest('td');
    const a = text?.getBoundingClientRect(), b = cell.getBoundingClientRect();
    return {
      value: field.value, text: text?.textContent,
      hiddenEditor: getComputedStyle(field).display === 'none',
      visible: text && getComputedStyle(text).display !== 'none',
      fits: a && a.left >= b.left && a.right <= b.right + 1 && a.top >= b.top && a.bottom <= b.bottom + 1,
      lines: a && a.height / parseFloat(getComputedStyle(text).lineHeight)
    };
  }));
  for (const [index, expected] of ['Южная Корея', 'Соединённые Штаты Америки', 'Китай'].entries()) {
    const country = countries[index];
    assert(country.hiddenEditor && country.visible && country.fits,
      'Country is clipped or still printed from an input: ' + JSON.stringify(country));
    assert.equal(country.value, expected);
    assert.equal(country.text, expected);
    // South Korea can fit on one line in a wider company-specific column.
    if (index === 1) assert(country.lines >= 1.8, 'Long country did not wrap: ' + JSON.stringify(country));
  }
  const row = page.locator(company === 'ooo'
    ? '#condOooTbody .custom-cond-row' : '#condIpCustomList .ip-custom-cond-row').last();
  const layout = await row.evaluate(row => {
    const label = row.querySelector('.cond-lbl .print-field-value, .ip-cond-label-print');
    const value = row.querySelector('.print-text-mirror, .ip-cond-value-print');
    const withinRow = el => {
      if (!el || getComputedStyle(el).display === 'none') return false;
      const a = el.getBoundingClientRect(), b = row.getBoundingClientRect();
      return a.left >= b.left && a.right <= b.right + 1 && a.top >= b.top && a.bottom <= b.bottom + 1;
    };
    return { label: label?.textContent, value: value?.textContent, fits: withinRow(label) && withinRow(value) };
  });
  assert.equal(layout.label, LABEL);
  assert.equal(layout.value, VALUE);
  assert(layout.fits, 'Condition label/value overflows its row: ' + JSON.stringify(layout));
}

module.exports = { prepareWrapping, assertWrapping };
