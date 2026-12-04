import { expect, test } from '@playwright/test';
import { login, gotoSection, listGallery } from './helpers';

test('generation uses the available wide content area without oversized side gutters', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1273 });
  await login(page);
  await gotoSection(page, 'generate');
  const main = await page.locator('.main').boundingBox();
  const layout = await page.locator('.generation-layout').boundingBox();
  expect(main).not.toBeNull();
  expect(layout).not.toBeNull();
  expect(layout!.x - main!.x).toBeLessThanOrEqual(32);
  expect(main!.x + main!.width - layout!.x - layout!.width).toBeLessThanOrEqual(32);
  await gotoSection(page, 'overview');
  expect((await page.locator('.content').boundingBox())!.width).toBeLessThanOrEqual(1240);
});

test('gallery detail actions have two paired rows and leave more width for the prompt', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await gotoSection(page, 'gallery');
  const item = (await listGallery(page)).find(image => image.archived)!;
  await page.locator(`.gallery-card[data-id="${item.id}"] .gallery-open`).click();
  const dialog = page.locator('[data-role="gallery-dialog"]');
  await expect(dialog).toBeVisible();
  const copy = (await dialog.getByRole('button', { name: '复制提示词', exact: true }).boundingBox())!;
  const reference = (await dialog.getByRole('button', { name: '作为参考图', exact: true }).boundingBox())!;
  const download = (await dialog.getByRole('link', { name: '下载', exact: true }).boundingBox())!;
  const remove = (await dialog.getByRole('button', { name: '删除', exact: true }).boundingBox())!;
  expect(Math.abs(copy.y - reference.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(download.y - remove.y)).toBeLessThanOrEqual(1);
  expect(download.y).toBeGreaterThan(copy.y + copy.height);
  const actions = (await dialog.locator('.lightbox-actions').boundingBox())!;
  const info = (await dialog.locator('.lightbox-info').boundingBox())!;
  expect(actions.width).toBeLessThan(240);
  expect(info.width).toBeGreaterThan(actions.width * 2);
});

test('log actions fill tall table rows and stay left-aligned in stacked cards', async ({ page }) => {
  await page.route(/\/admin\/api\/logs\?/, route => route.fulfill({
    json: {
      items: [{
        id: 1, requestId: 'layout-check', ts: '2026-11-30T15:20:46Z', category: 'request', endpoint: 'edits',
        apiKeyName: 'PROXY_API_KEY', model: 'agnes-image-2.5-flash', status: 200, ok: true,
        requested: 1, images: 1, failed: 0, durationMs: 26400, hasGalleryImages: true,
      }],
      nextBefore: null,
    },
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await gotoSection(page, 'logs');
  const row = page.locator('[data-role="logs-table"] tbody tr').first();
  await expect(row.getByRole('button', { name: '查看请求详情' })).toBeVisible();
  // Wrapped model and API-KEY names make rows taller than the action buttons.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('[data-role="logs-table"] tbody td:first-child { height: 120px; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  const geometry = () => row.evaluate(tr => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, middle: rect.top + rect.height / 2 };
    };
    const cell = tr.lastElementChild!;
    return { row: box(tr), cell: box(cell), buttons: [...cell.querySelectorAll('.icon-btn')].map(box) };
  });

  const table = await geometry();
  expect(table.buttons).toHaveLength(2);
  expect(Math.abs(table.cell.top - table.row.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(table.cell.bottom - table.row.bottom)).toBeLessThanOrEqual(1);
  for (const button of table.buttons) {
    expect(Math.abs(button.middle - table.row.middle)).toBeLessThanOrEqual(2);
  }

  await page.setViewportSize({ width: 375, height: 800 });
  const stacked = await geometry();
  expect(stacked.buttons[0].left - stacked.cell.left).toBeLessThan(24);
});

test('log table stays inside its wrapper when errors and account names are long', async ({ page }) => {
  await page.route(/\/admin\/api\/logs\?/, route => route.fulfill({
    json: {
      items: [
        {
          id: 1, requestId: 'layout-overflow', ts: '2026-12-04T04:57:18Z', category: 'request', endpoint: 'generations',
          apiKeyName: 'WEB', model: 'agnes-image-2.5-flash', status: 200, ok: true,
          requested: 1, images: 1, failed: 0, durationMs: 21700, hasGalleryImages: true,
          attempts: [{ accountName: 'long.account.identifier.one@example.invalid' }],
        },
        {
          id: 2, requestId: 'layout-overflow-2', ts: '2026-12-04T04:51:00Z', category: 'request', endpoint: 'generations',
          apiKeyName: 'pc', model: 'agnes-image-2.5-flash', status: 429, ok: false,
          requested: 1, images: 0, failed: 1, durationMs: 1234, hasGalleryImages: false,
          attempts: [{
            accountName: 'long.account.identifier.two@example.invalid', code: 'rate_limit_exceeded',
            message: 'Too many requests from this account, please retry after a while', status: 429,
          }],
        },
      ],
      nextBefore: null,
    },
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await gotoSection(page, 'logs');
  await expect(page.locator('[data-role="logs-table"] tbody tr').first()).toBeVisible();
  const geometry = await page.evaluate(() => {
    const wrap = document.querySelector('[data-section="logs"] .table-wrap')!;
    const table = document.querySelector('[data-role="logs-table"]')!;
    const buttons = [...table.querySelectorAll('tbody tr .icon-btn')];
    return {
      wrapClientWidth: wrap.clientWidth,
      wrapRight: wrap.getBoundingClientRect().right,
      tableScrollWidth: table.scrollWidth,
      maxButtonRight: Math.max(...buttons.map(button => button.getBoundingClientRect().right)),
    };
  });
  // A long error must not reserve a fixed-width column that pushes the table
  // past the wrapper and clips the action buttons.
  expect(geometry.tableScrollWidth).toBeLessThanOrEqual(geometry.wrapClientWidth);
  expect(geometry.maxButtonRight).toBeLessThanOrEqual(geometry.wrapRight + 0.5);
});
