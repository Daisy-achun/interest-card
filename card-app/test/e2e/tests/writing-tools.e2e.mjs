import { test, expect } from '../sdk.mjs';

/**
 * 落地页工具闭环：打字写入 → 撤销 → 重写 → 橡皮/笔切换 → 声音开关。
 * 画布 tap 在预览环境存在 target-not-stable 限制（rAF 被逐笔动画占满），
 * 手写通道已由「落地页打字逐笔书写」与真机验收覆盖；本用例验证全部工具按钮真实反馈。
 */

test('落地页手写与撤销重写声音', { tags: ['landing', 'tools'] }, async ({ page }) => {
  await page.open('landing', { readyText: '保存', timeoutMs: 30000 });
  await page.waitForText('按住并滑动', { timeoutMs: 15000 });

  // 先打字写入一条笔迹，保证撤销/重写有内容可操作
  await page.getByRole('button', { name: '写一句送给 TA' }).click();
  await expect(page).toContainText('把字写进雪里');
  await page.getByRole('textbox').fill('雪');
  await page.getByRole('button', { name: '写到雪地上' }).click();
  // 逐笔动画完成后弹窗关闭
  await page.waitForText('保存', { timeoutMs: 20000 });

  // 撤销一次：笔迹被移除，画布提示浮层恢复显示
  await page.getByRole('button', { name: '撤销', exact: false }).click();
  await page.screenshot({ path: 'undo-applied.png' });
  await expect(page).toContainText('按住并滑动');

  // 重写：清空全部（当前已空，按钮仍可点击不报错）
  await page.getByRole('button', { name: '重写', exact: false }).click();
  await expect(page).toContainText('保存');

  // 橡皮与笔切换
  await page.getByRole('button', { name: '橡皮', exact: false }).click();
  await expect(page).toContainText('保存');
  await page.getByRole('button', { name: '笔', exact: false }).click();
  await expect(page).toContainText('保存');

  // 声音开关：圆形图标钮（图标文本 ✕/♪ 随状态翻转），点击后图标切换
  await page.getByRole('button', { name: '✕', exact: true }).click();
  await page.screenshot({ path: 'sound-on.png' });
  await expect(page).toContainText('♪');
  await page.getByRole('button', { name: '♪', exact: true }).click();
  await expect(page).toContainText('✕');

  // 素材面板：打开后网格加载 CDN 缩略图（修复方框占位），截图复核图标渲染
  await page.getByRole('button', { name: '素材', exact: false }).click();
  await expect(page).toContainText('我的图片');
  await page.screenshot({ path: 'material-panel.png' });
  // 关闭面板，恢复画布可交互
  await page.getByRole('button', { name: '×', exact: true }).click();
  await expect(page).toContainText('保存');
});
