import { test, expect } from './sdk.mjs';

test('WebGL 渲染与控制按钮', { tags: ['smoke', 'webgl'] }, async ({ page }) => {
  await page.checkWebgl();
  await page.open('feed');
  await expect(page).toContainText('按场景实际就绪反馈替换');
  await expect(page.getByRole('canvas').nth(0)).toBeVisible();
  await page.screenshot({ path: 'webgl-ready.png' });
  await page.getByRole('button', { name: '按实际场景控制按钮替换' }).click();
  await expect(page).toContainText('按操作后的特有反馈替换');
  await page.screenshot({ path: 'webgl-after-control.png' });
});
