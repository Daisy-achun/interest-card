import { test, expect } from '../sdk.mjs';

test('卡面自动轮播三种场景与四类寄语', { tags: ['card', 'writing'] }, async ({ page }) => {
  await page.open('feed');
  for (const text of ['生日快乐呀', '想和你看海', '新年皆如愿', '又一年有你']) {
    await page.waitForText(text, { timeoutMs: 50000 });
    await expect(page).toContainText(text);
  }
});
