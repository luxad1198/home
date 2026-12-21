// Базовые функциональные проверки КП. Запуск: node --test scripts/smoke-tests.cjs
// Зависимость: npm install --no-save --package-lock=false playwright@1.56.1
//             npx playwright install chromium
'use strict';

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp'
};

let server;
let browser;
let baseURL;

function amount(text) {
  const value = Number(String(text).replace(/[\s\u00a0\u202f₽]/g, '').replace(',', '.'));
  assert(Number.isFinite(value), 'Некорректная сумма: ' + text);
  return value;
}

async function money(page, selector) {
  return amount(await page.locator(selector).innerText());
}

async function withCleanPage(check, contextOptions = {}) {
  // Каждая проверка получает новый профиль браузера и пустой localStorage.
  const context = await browser.newContext({ locale: 'ru-RU', ...contextOptions });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Проверки основных функций не должны зависеть от доступности CDN для Word.
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.__printCalls = 0;
    window.print = () => { window.__printCalls += 1; };
  });

  try {
    const response = await page.goto(baseURL, { waitUntil: 'load' });
    assert(response && response.ok(), 'Не загрузилась локальная версия сайта');
    assert.equal(await page.locator('#companySelect').count(), 1, 'Основной интерфейс не инициализирован');
    await check(page);
    assert.deepEqual(errors, [], 'Ошибки JavaScript: ' + errors.join('; '));
  } finally {
    await context.close();
  }
}

before(async () => {
  // Небольшой локальный HTTP-сервер вместо публикации тестового сайта.
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const name = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!/^(index\.html|app\.js|style\.css|[a-zA-Z0-9_-]+\.webp)$/.test(name)) {
      res.writeHead(404).end('Not found');
      return;
    }
    fs.readFile(path.join(ROOT, name), (error, bytes) => {
      if (error) {
        res.writeHead(404).end('Not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(name)] });
      res.end(bytes);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseURL = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

test('ui: Приложение открывается: ООО, одна позиция, нулевой итог', async () => {
  await withCleanPage(async page => {
    assert.equal(await page.locator('#companySelect').inputValue(), 'ooo');
    assert.equal(await page.locator('#tableBody tr').count(), 1);
    assert.equal(await money(page, '#grandTotal'), 0);
    assert(await page.locator('#btnPrint').isVisible());
  });
});

test('ui: Переключение трёх компаний меняет шапку, подпись и налоговые надписи', async () => {
  await withCleanPage(async page => {
    const cases = [
      { id: 'ooo', person: 'Марков Д.Е.', price: 'НДС 22%', vat: '22%', isIp: false },
      { id: 'ip', person: 'Захаров М.С.', price: 'НДС 5%', vat: '5%', isIp: true },
      { id: 'ip-glazyrin', person: 'Глазырин А.А.', price: 'без НДС', vat: 'не начисляется', isIp: true }
    ];
    for (const item of cases) {
      await page.locator('#companySelect').selectOption(item.id);
      assert.equal((await page.locator('#signPersonName').innerText()).trim(), item.person);
      assert((await page.locator('#thPriceCol').innerText()).includes(item.price));
      assert((await page.locator('#lblVatType').innerText()).includes(item.vat));
      assert.equal(await page.locator('#headIp').isVisible(), item.isIp);
      assert.equal(await page.locator('#headOoo').isVisible(), !item.isIp);
    }
  });
});

for (const company of [
  { id: 'ooo', vat: 'НДС 22%', vatRub: 712, vatKop: '66', vatWords: 'семьсот двенадцать' },
  { id: 'ip', vat: 'НДС 5%', vatRub: 188, vatKop: '19', vatWords: 'сто восемьдесят восемь' },
  { id: 'ip-glazyrin', vat: 'НДС не облагается' }
]) {
  test('spec: Спецификация и сумма прописью: ' + company.id, async () => {
    await withCleanPage(async page => {
      await page.locator('#companySelect').selectOption(company.id);
      const first = page.locator('#tableBody tr').first();
      await first.locator('.col-name').fill('Тестовое оборудование');
      await first.locator('.col-qty').fill('3');
      await first.locator('.col-price').fill('1250,50');
      assert.equal(await money(page, '#tableBody tr:first-child .col-total'), 3751.5);

      await page.locator('#btnAddRow').click();
      const second = page.locator('#tableBody tr').last();
      await second.locator('.col-name').fill('Дополнительная позиция');
      await second.locator('.col-qty').fill('2');
      await second.locator('.col-price').fill('100,25');
      assert.equal(await money(page, '#tableBody tr:last-child .col-total'), 200.5);
      assert.equal(await money(page, '#grandTotal'), 3952);
      const words = (await page.locator('#textTotalBlock').innerText())
        .replace(/\s+/g, ' ');
      assert(words.includes('3 952 (три тысячи девятьсот пятьдесят два) рубля 00 копеек'),
        'Wrong grand total in words: ' + words);
      assert(words.includes(company.vat), 'Wrong VAT regime: ' + words);
      if (company.vatRub !== undefined) {
        const expectedVat = company.vatRub + ' (' + company.vatWords + ') рублей ' +
          company.vatKop + ' копеек';
        assert(words.includes(expectedVat), 'Wrong VAT amount in words: ' + words);
      } else {
        assert(!words.includes('в том числе НДС'), 'VAT was introduced for the VAT-exempt company');
      }
    });
  });
}

test('equipment: Добавление и удаление позиций: перенумерация и сохранение последней строки', async () => {
  await withCleanPage(async page => {
    const rows = page.locator('#tableBody tr');
    await rows.first().locator('.col-name').fill('Первая позиция');
    await page.locator('#btnAddRow').click();
    await rows.last().locator('.col-name').fill('Вторая позиция');
    assert.equal(await rows.count(), 2);
    await rows.first().locator('.btn-del').click();
    assert.equal(await rows.count(), 1);
    assert.equal((await rows.first().locator('.row-idx').innerText()).trim(), '1');
    assert.equal(await rows.first().locator('.col-name').inputValue(), 'Вторая позиция');

    await rows.first().locator('.btn-del').click();
    assert.equal(await rows.count(), 1, 'Последняя строка должна очищаться, а не удаляться');
    assert.equal(await rows.first().locator('.col-name').inputValue(), '');
    assert.equal(await money(page, '#grandTotal'), 0);
  });
});

test('validation: Неверные количество/цена блокируют печать, исправление разрешает её', async () => {
  await withCleanPage(async page => {
    const row = page.locator('#tableBody tr').first();
    await row.locator('.col-name').fill('Проверка печатного зеркала');
    await row.locator('.col-qty').fill('0');
    assert.equal(await row.locator('.col-qty').getAttribute('aria-invalid'), 'true');
    assert.equal((await page.locator('#grandTotal').innerText()).trim(), '—');
    await page.locator('#btnPrint').click();
    assert.equal(await page.evaluate(() => window.__printCalls), 0);

    await row.locator('.col-qty').fill('2');
    await row.locator('.col-price').fill('12,345');
    assert.equal(await row.locator('.col-price').getAttribute('aria-invalid'), 'true');
    await page.locator('#btnPrint').click();
    assert.equal(await page.evaluate(() => window.__printCalls), 0);

    await row.locator('.col-price').fill('12,30');
    assert.equal(await money(page, '#grandTotal'), 24.6);
    await page.locator('#btnPrint').click();
    assert.equal(await page.evaluate(() => window.__printCalls), 1);
    assert.equal(
      await row.locator('.print-text-mirror').first().textContent(),
      'Проверка печатного зеркала'
    );
  });
});

test('storage: localStorage восстанавливает компанию, клиента, позиции и итог после обновления', async () => {
  await withCleanPage(async page => {
    await page.locator('#companySelect').selectOption('ip-glazyrin');
    await page.locator('#clientBoxIp').fill('Тестовый заказчик');
    const row = page.locator('#tableBody tr').first();
    await row.locator('.col-name').fill('Сервер для сохранения');
    await row.locator('.col-qty').fill('4');
    await row.locator('.col-price').fill('42,50');
    assert.equal(await money(page, '#grandTotal'), 170);
    await page.reload({ waitUntil: 'load' });

    assert.equal(await page.locator('#companySelect').inputValue(), 'ip-glazyrin');
    assert.equal(await page.locator('#clientBoxIp').inputValue(), 'Тестовый заказчик');
    assert.equal(await page.locator('#tableBody tr').count(), 1);
    assert.equal(await page.locator('#tableBody .col-name').inputValue(), 'Сервер для сохранения');
    assert.equal(await page.locator('#tableBody .col-qty').inputValue(), '4');
    assert.equal(await money(page, '#grandTotal'), 170);
  });
});

for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
  test('delivery: Конструктор, ручной срок и сохранение для ' + company, async () => {
    await withCleanPage(async page => {
      const days = page.locator('#deliveryDaysInput');
      const unit = page.locator('#deliveryUnitSelect');
      const source = page.locator(company === 'ooo' ? '#condOooDeliveryTime' : '#ipDeliveryTime');
      const editor = page.locator(company === 'ooo' ? '#condOooDeliveryTime'
        : company === 'ip' ? '.ip-standard-value-editor' : '#ipDeliveryTime');
      // Selecting a company reads its existing term rather than applying the
      // other company's numeric control or overwriting its default wording.
      for (const other of ['ooo', 'ip', 'ip-glazyrin']) {
        await page.locator('#companySelect').selectOption(other);
        assert(await days.isVisible(), 'Delivery control is hidden for ' + other);
        assert.equal(await days.inputValue(), other === 'ooo' ? '5-10' : '1-2');
        assert.equal(await unit.inputValue(), other === 'ooo' ? 'work_days' : 'weeks');
        assert.equal(await page.locator(other === 'ooo' ? '#condOooDeliveryTime' : '#ipDeliveryTime').inputValue(),
          other === 'ooo' ? '5-10 (пять-десять) рабочих дней' : '1-2 недели');
      }
      await page.locator('#companySelect').selectOption(company);
      await days.fill('7-14');
      await unit.selectOption('cal_days');
      const generated = '7-14 (семь-четырнадцать) календарных дней';
      assert.equal(await source.inputValue(), generated);
      const mirror = company === 'ooo' ? '#rowDeliveryTime .print-text-mirror' : '#ipDeliveryTime ~ .ip-standard-value-print';
      await page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent === value, [mirror, generated]);
      for (const other of ['ooo', 'ip', 'ip-glazyrin'].filter(other => other !== company)) {
        await page.locator('#companySelect').selectOption(other);
        assert.equal(await days.inputValue(), other === 'ooo' ? '5-10' : '1-2', 'Changed another company');
      }
      await page.locator('#companySelect').selectOption(company);
      await page.reload({ waitUntil: 'load' });
      assert.equal(await source.inputValue(), generated);
      assert.equal(await days.inputValue(), '7-14');
      assert.equal(await unit.inputValue(), 'cal_days');

      await editor.fill('14 календарных дней');
      assert.equal(await days.inputValue(), '14');
      assert.equal(await unit.inputValue(), 'cal_days');
      const manual = 'По согласованию с заказчиком после подтверждения наличия';
      await editor.fill(manual);
      assert.equal(await days.inputValue(), '');
      assert(await page.locator('#deliveryBuilderHint').isVisible());
      await page.locator('#companySelect').selectOption(company === 'ooo' ? 'ip' : 'ooo');
      await page.locator('#companySelect').selectOption(company);
      await page.reload({ waitUntil: 'load' });
      assert.equal(await source.inputValue(), manual);
      assert.equal(await days.inputValue(), '');
      await unit.selectOption('cal_days');
      assert.equal(await source.inputValue(), manual, 'Changing an empty builder unit erased a manual clause');
      await unit.selectOption('work_days');
      await days.fill('9');
      assert.equal(await source.inputValue(), '9 (девять) рабочих дней');
      assert.equal(await page.locator('#deliveryBuilderHint').isVisible(), false);
      await days.fill('');
      assert.equal(await source.inputValue(), '', 'Cleared builder kept a stale delivery term');
    });
  });
}

for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
  test('delivery: Удаление позиций исправляет устаревшую панель для ' + company, async () => {
    await withCleanPage(async page => {
      await page.locator('#companySelect').selectOption(company);
      const source = page.locator(company === 'ooo' ? '#condOooDeliveryTime' : '#ipDeliveryTime');
      const editor = page.locator(company === 'ooo' ? '#condOooDeliveryTime'
        : company === 'ip' ? '.ip-standard-value-editor' : '#ipDeliveryTime');
      const days = page.locator('#deliveryDaysInput');
      await editor.fill('2-3 недели');
      await page.locator('#btnAddRow').click();
      await page.locator('#btnAddRow').click();
      const restoreOldPanel = async () => {
        // Model the reported mismatch without pretending a user changed the term.
        // Native form restoration need not dispatch input/change events.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.evaluate(() => {
          document.getElementById('deliveryDaysInput').value = '1-2';
          document.getElementById('deliveryUnitSelect').value = 'weeks';
        });
        assert.equal(await days.inputValue(), '1-2');
        assert.equal(await source.inputValue(), '2-3 недели');
      };
      for (const remaining of [2, 1, 1]) {
        await restoreOldPanel();
        await page.locator('#tableBody tr .btn-del').first().click();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await days.inputValue(), '2-3', 'Deleting equipment left the numeric panel stale');
        assert.equal(await page.locator('#tableBody tr').count(), remaining);
        assert.equal(await source.inputValue(), '2-3 недели', 'Deleting equipment rewrote the delivery term');
        assert.equal(await page.locator('#deliveryUnitSelect').inputValue(), 'weeks');
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rtstandard_calc_full_state_v2')));
        assert.equal(company === 'ooo' ? saved.condOoo[0] : saved.ipConditionsByCompany[company].values[0], '2-3 недели');
      }
      for (const event of ['pageshow', 'focus']) {
        await restoreOldPanel();
        await page.evaluate(event => window.dispatchEvent(new Event(event)), event);
        await page.waitForFunction(() => document.getElementById('deliveryDaysInput').value === '2-3');
        assert.equal(await source.inputValue(), '2-3 недели');
      }
      await page.reload({ waitUntil: 'load' });
      assert.equal(await days.inputValue(), '2-3');
      assert.equal(await source.inputValue(), '2-3 недели');
    });
  });
}

test('delivery: Общая синхронизация сохраняет незаконченный ввод диапазона', async () => {
  await withCleanPage(async page => {
    await page.locator('#companySelect').selectOption('ip');
    const days = page.locator('#deliveryDaysInput');
    await days.fill('2-');
    // Let saveState's presentation frame run while the numeric editor has focus.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await days.inputValue(), '2-');
    assert(await days.evaluate(el => el === document.activeElement));
    await days.press('End');
    await days.press('3');
    await page.locator('#tableBody .col-name').focus();
    await page.locator('#btnAddRow').click();
    await page.waitForFunction(() => document.getElementById('deliveryDaysInput').value === '2-3');
    assert.equal(await page.locator('#ipDeliveryTime').inputValue(), '2-3 (две-три) недели');
  });
});

test('delivery: Удалённый срок Глазырина, переключение и очистка', async () => {
  await withCleanPage(async page => {
    const days = page.locator('#deliveryDaysInput');
    await page.locator('#companySelect').selectOption('ip-glazyrin');
    await page.locator('#ipDeliveryTime').locator('..').locator('.ip-standard-delete').click();
    assert.equal(await days.isEnabled(), false);
    await page.reload({ waitUntil: 'load' });
    assert.equal(await days.isEnabled(), false);
    await page.locator('#companySelect').selectOption('ip');
    assert(await days.isEnabled());
    await page.locator('#companySelect').selectOption('ip-glazyrin');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#btnClearForm').click();
    assert(await days.isEnabled());
    assert.equal(await days.inputValue(), '1-2');
    assert.equal(await page.locator('#deliveryUnitSelect').inputValue(), 'weeks');
  });
});

for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
  test('date: Автодата, ручная дата и возврат к сегодняшней для ' + company, async () => {
    await withCleanPage(async page => {
      await page.clock.install({ time: new Date('2026-12-31T12:00:00+03:00') });
      await page.locator('#tableBody .col-name').fill('Сохранённое оборудование');
      await page.locator('#tableBody .col-qty').fill('2');
      await page.locator('#tableBody .col-price').fill('1200');
      await page.evaluate(company => {
        const key = 'rtstandard_calc_full_state_v2';
        const state = JSON.parse(localStorage.getItem(key));
        Object.assign(state, {
          company, clientOoo: 'Заказчик', clientIp: 'Заказчик', kpNumOoo: '77', kpNumIp: '88',
          docDateOoo: '20 ноября 2026 года', docDateIp: '«20» ноября 2026 года'
        });
        delete state.dateIsManual; // A draft from before automatic/manual dates were distinguished.
        localStorage.setItem(key, JSON.stringify(state));
      }, company);
      await page.reload({ waitUntil: 'load' });
      const field = page.locator(company === 'ooo' ? '#docDate' : '#docDateIp');
      assert.equal(await field.inputValue(), company === 'ip' ? '«31» декабря 2026 года' : '31 декабря 2026 года');
      assert.equal(await page.locator('#kpPrefix').textContent(), '12-31/');
      assert.equal(await money(page, '#grandTotal'), 2400);

      await field.fill('15 ноября 2026 года');
      await page.locator('#tableBody .col-name').focus();
      await page.clock.setFixedTime(new Date('2027-01-01T12:00:00+03:00'));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.reload({ waitUntil: 'load' });
      assert.equal(await field.inputValue(), company === 'ip' ? '«15» ноября 2026 года' : '15 ноября 2026 года');
      assert.equal(await page.locator('#kpPrefix').textContent(), '11-15/');
      assert.equal(await page.locator('#companySelect').inputValue(), company);
      assert.equal(await page.locator(company === 'ooo' ? '#clientBox' : '#clientBoxIp').inputValue(), 'Заказчик');
      assert.equal(await page.locator(company === 'ooo' ? '#kpNumInput' : '#kpNumInputIp').inputValue(), company === 'ooo' ? '77' : '88');
      assert.equal(await page.locator('#tableBody .col-name').inputValue(), 'Сохранённое оборудование');

      for (const otherCompany of ['ooo', 'ip', 'ip-glazyrin']) {
        await page.locator('#companySelect').selectOption(otherCompany);
        assert.equal(await page.locator(otherCompany === 'ooo' ? '#docDate' : '#docDateIp').inputValue(),
          otherCompany === 'ip' ? '«15» ноября 2026 года' : '15 ноября 2026 года');
      }
      await page.locator('#companySelect').selectOption(company);

      await page.locator('#btnToday').click();
      assert.equal(await field.inputValue(), company === 'ip' ? '«01» января 2027 года' : '01 января 2027 года');
      assert.equal(await page.locator('#kpPrefix').textContent(), '01-01/');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rtstandard_calc_full_state_v2')));
      assert.equal(saved.dateIsManual, false);
      assert.equal('docDateOoo' in saved || 'docDateIp' in saved, false, 'Automatic date must not become stale in storage');
      await page.clock.setFixedTime(new Date('2027-01-02T12:00:00+03:00'));
      await page.reload({ waitUntil: 'load' });
      assert.equal(await field.inputValue(), company === 'ip' ? '«02» января 2027 года' : '02 января 2027 года');
      assert.equal(await money(page, '#grandTotal'), 2400);
    }, { timezoneId: 'Europe/Moscow' });
  });
}

for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
  test('date: Дата и номер синхронизируются после восстановления поля для ' + company, async () => {
    await withCleanPage(async page => {
      await page.clock.install({ time: new Date('2026-12-08T12:00:00+03:00') });
      await page.reload({ waitUntil: 'load' });
      await page.locator('#companySelect').selectOption(company);
      const field = page.locator(company === 'ooo' ? '#docDate' : '#docDateIp');
      const expected = company === 'ip' ? '«08» декабря 2026 года' : '08 декабря 2026 года';
      const currentAppearance = await field.screenshot();
      const restoreOldFields = async () => page.evaluate(() => {
        // Browser form restoration can change input values without a user edit.
        document.getElementById('docDate').value = '02 декабря 2026 года';
        document.getElementById('docDateIp').value = '«02» декабря 2026 года';
      });
      for (const [target, event] of [
        ['window', 'focus'], ['window', 'pageshow'],
        ['document', 'visibilitychange'], ['window', 'beforeprint']
      ]) {
        await restoreOldFields();
        assert.equal(await page.locator('#kpPrefix').textContent(), '12-08/');
        await page.evaluate(({ target, event }) => (target === 'window' ? window : document).dispatchEvent(new Event(event)), { target, event });
        assert.equal(await field.inputValue(), expected, event + ': date stayed stale while number was current');
        assert((await field.screenshot()).equals(currentAppearance), event + ': visible date did not refresh');
      }
      await restoreOldFields();
      await page.clock.fastForward(61000);
      assert.equal(await field.inputValue(), expected, 'Same-day timer must repair a restored old value');
      await restoreOldFields();
      await page.locator('#companySelect').selectOption(company === 'ooo' ? 'ip' : 'ooo');
      await page.locator('#companySelect').selectOption(company);
      assert.equal(await field.inputValue(), expected, 'Company switch must not reveal a stale date');
      assert.equal(await page.locator('#kpPrefix').textContent(), '12-08/');
    }, { timezoneId: 'Europe/Moscow' });
  });
}

test('date: Смена дня, возврат к вкладке и печать обновляют только автоматическую дату', async () => {
  await withCleanPage(async page => {
    await page.clock.install({ time: new Date('2026-12-31T23:59:30+03:00') });
    await page.reload({ waitUntil: 'load' });
    await page.clock.fastForward(61000);
    assert.equal(await page.locator('#docDate').inputValue(), '01 января 2027 года');
    assert.equal(await page.locator('#kpPrefix').textContent(), '01-01/');
    assert((await page.title()).endsWith('01-01-1'));
    for (const [month, target, event] of [
      ['02', 'window', 'focus'], ['03', 'document', 'visibilitychange'],
      ['04', 'window', 'pageshow'], ['05', 'window', 'beforeprint']
    ]) {
      await page.clock.setFixedTime(new Date(`2027-${month}-01T12:00:00+03:00`));
      await page.evaluate(({ target, event }) => (target === 'window' ? window : document).dispatchEvent(new Event(event)), { target, event });
      assert.equal(await page.locator('#kpPrefix').textContent(), `${month}-01/`);
    }
    await page.locator('#docDate').fill('Согласованная дата');
    await page.clock.setFixedTime(new Date('2027-05-02T12:00:00+03:00'));
    await page.clock.fastForward(86400000);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    assert.equal(await page.locator('#docDate').inputValue(), 'Согласованная дата');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#btnClearForm').click();
    assert.equal(await page.locator('#docDate').inputValue(), '02 мая 2027 года');
  }, { timezoneId: 'Europe/Moscow' });
});

test('date: Сегодня определяется по часовому поясу браузера', async () => {
  for (const [timezoneId, expected] of [['Europe/Moscow', '01 января 2027 года'], ['America/Los_Angeles', '31 декабря 2026 года']]) {
    await withCleanPage(async page => {
      await page.clock.install({ time: new Date('2027-01-01T04:30:00Z') });
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.locator('#docDate').inputValue(), expected);
    }, { timezoneId });
  }
});

for (const company of ['ooo', 'ip', 'ip-glazyrin']) {
  test('calculator: Калькулятор: финансовый итог для ' + company, async () => {
    await withCleanPage(async page => {
      await page.locator('#companySelect').selectOption(company);
      await page.locator('#calcCostVat').fill('12200');
      await page.locator('#calcProfitTarget').fill('1500');
      const expected = company === 'ooo'
        ? 14640
        : company === 'ip'
          ? 13700 / (1 - 5 / 105 - 0.07)
          : 13700 / 0.95;
      const actual = Number(await page.locator('#resSaleVat').getAttribute('data-val'));
      assert(Number.isFinite(actual), 'Калькулятор не вернул числовой результат');
      assert(Math.abs(actual - expected) < 0.02,
        'Неверная цена для ' + company + ': ' + actual + ' вместо ' + expected);
      // Also verify what a user actually sees, not only the hidden data-val.
      assert.equal(await money(page, '#resSaleVat'), Number(expected.toFixed(2)),
        'Incorrect displayed final price for ' + company);
      const expectedTax = company === 'ooo' ? 500
        : company === 'ip' ? expected * 0.07 : expected * 0.05;
      const expectedVat = company === 'ooo' ? 440
        : company === 'ip' ? expected * (5 / 105) : 0;
      const expectedCostNet = company === 'ooo' ? 10000 : 12200;
      assert.equal(await money(page, '#resCostNet'), expectedCostNet);
      assert.equal(await money(page, '#resNetProfit'), 1500);
      assert.equal(await money(page, '#resProfitTax'), Number(expectedTax.toFixed(2)),
        'Incorrect displayed tax for ' + company);
      assert.equal(await money(page, '#resVatPayable'), Number(expectedVat.toFixed(2)),
        'Incorrect displayed VAT for ' + company);
    });
  });
}

test('calculator: Калькулятор сообщает о некорректных финансовых данных', async () => {
  await withCleanPage(async page => {
    await page.locator('#calcCostVat').fill('-100');
    assert.equal(await page.locator('#calcCostVat').getAttribute('aria-invalid'), 'true');
    assert.equal((await page.locator('#resSaleVat').innerText()).trim(), '—');
    await page.locator('#calcCostVat').fill('100');
    assert.notEqual((await page.locator('#resSaleVat').innerText()).trim(), '—');
  });
});
