import { test, expect } from './sdk.mjs';

test('按钮反馈与 CTA 跳转', { tags: ['smoke', 'navigation'] }, async ({ page }) => {
  await page.open('feed');
  await page.screenshot({ path: 'feed-ready.png' });
  await page.getByRole('button', { name: '按项目实际按钮替换' }).click();
  await expect(page).toContainText('按实际操作反馈替换');
  await page.screenshot({ path: 'feed-result.png' });
  await page.follow('按实际宿主 CTA 替换');
  await expect(page).toHaveRoute('pages/detail/index');
  await expect(page).toContainText('按目标页实际业务内容替换');
  await page.screenshot({ path: 'landing-ready.png' });
});
