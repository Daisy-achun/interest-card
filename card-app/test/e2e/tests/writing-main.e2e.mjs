import { test, expect } from '../sdk.mjs';

test('宿主 CTA 进入落地页', { tags: ['smoke', 'navigation'] }, async ({ page }) => {
  await page.open('feed');
  await page.waitForText('生日祝福', { timeoutMs: 50000 });
  // 实点宿主按钮进入落地页
  await page.follow('写一份寄语');
  await expect(page).toHaveRoute('pages/index/index');
  // 落地页首屏承接：顶部场景切换与底部工具栏
  await expect(page).toContainText('雪地');
  await page.waitForText('保存', { timeoutMs: 30000 });
  await page.screenshot({ path: 'landing-ready.png' });
});

test('落地页场景与背景切换', { tags: ['landing'] }, async ({ page }) => {
  await page.open('landing', { readyText: '保存', timeoutMs: 30000 });
  // 单行只显示前 3 款背景（绒雪/雪林/暮雪木屋），其余收进「更多」
  await expect(page).toContainText('绒雪');
  await expect(page).toContainText('更多 ▾');
  await expect(page).not.toContainText('晴日庭院');
  // 展开「更多」面板：完整背景分组出现
  await page.getByRole('button', { name: '更多 ▾' }).click();
  await expect(page).toContainText('晴日庭院');
  await page.screenshot({ path: 'landing-looks-expanded.png' });
  // 在展开面板中点第 4 款背景：面板收起，按钮文字切换为当前背景名
  await page.getByRole('button', { name: '晴日庭院' }).click();
  await expect(page).not.toContainText('更多 ▾');
  await expect(page).toContainText('晴日庭院');
  await page.screenshot({ path: 'landing-look-switched.png' });
  // 点当前背景名按钮可再次展开；点「收起」关闭面板
  await page.getByRole('button', { name: '晴日庭院' }).click();
  await expect(page).toContainText('收起 ▴');
  await page.getByRole('button', { name: '收起 ▴' }).click();
  await expect(page).toContainText('晴日庭院');
  // 切换到沙滩场景：背景条恢复该场景前 3 + 「更多」，场景切换在底部导航第一行
  await page.getByRole('button', { name: '沙滩', exact: false }).click();
  await expect(page).toContainText('金沙');
  await expect(page).toContainText('更多 ▾');
  await page.screenshot({ path: 'landing-sand.png' });
});

test('落地页打字逐笔书写', { tags: ['landing', 'writing'] }, async ({ page }) => {
  await page.open('landing', { readyText: '保存', timeoutMs: 30000 });
  // 打字弹窗：输入文字 + 选字体 + 确认写入
  await page.getByRole('button', { name: '打字' }).click();
  await expect(page).toContainText('把字写进雪里');
  // 打字面板内唯一 textbox（无 accessible name，快照 label 为空）
  await page.getByRole('textbox').fill('等你一起看雪');
  await page.screenshot({ path: 'text-dialog.png' });
  await page.getByRole('button', { name: '写到雪地上' }).click();
  // 逐笔动画完成：弹窗关闭回到舞台
  await page.waitForText('保存', { timeoutMs: 20000 });
  await page.screenshot({ path: 'text-inked.png' });
});

test('落地页素材面板与撤销', { tags: ['landing', 'tools'] }, async ({ page }) => {
  await page.open('landing', { readyText: '保存', timeoutMs: 30000 });
  // 素材面板：场景应景素材
  await page.getByRole('button', { name: '素材' }).click();
  await expect(page).toContainText('雪花');
  await page.screenshot({ path: 'materials-panel.png' });
  // 选择一个素材进入放置态
  await page.getByRole('button', { name: '雪花' }).click();
  await expect(page).toContainText('点画面放置');
  await page.screenshot({ path: 'material-pending.png' });
  // 关闭弹层回到舞台
  await page.getByRole('button', { name: '撤销', exact: false }).click();
  await page.waitForText('保存', { timeoutMs: 15000 });
});

test('制作历史恢复和删除存档', { tags: ['landing', 'history'] }, async ({ page }) => {
  await page.open('landing', { readyText: '保存', timeoutMs: 30000 });
  await page.getByRole('button', { name: '打字' }).click();
  await page.getByRole('textbox').fill('等雪');
  await page.getByRole('button', { name: '写到雪地上' }).click();
  await page.waitForText('保存', { timeoutMs: 20000 });
  await page.getByText('保存').click();
  await page.waitForText('已保存到制作历史', { timeoutMs: 25000 });
  await page.getByText('关闭').click();
  await page.getByText('撤销').click();
  await expect(page).toContainText('按住并滑动');

  await page.getByText('制作历史').click();
  await page.waitForText('预览', { timeoutMs: 10000 });
  await page.screenshot({ path: 'work-history.png' });
  await page.getByText('雪地 · 绒雪').click();
  await expect(page).toContainText('已恢复存档，可以继续创作');
  await expect(page).not.toContainText('按住并滑动');
  await page.screenshot({ path: 'work-restored.png' });

  await page.getByText('制作历史').click();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.waitForText('删除作品？', { timeoutMs: 10000 });
  await page.getByText('确认删除').click();
  await expect(page).toContainText('保存的作品会出现在这里');
});
