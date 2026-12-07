# 项目 E2E 通用指南

诊断用 `page.logs({ since, limit, level, clear })` 分页读取当前页日志，`hasMore` 时继续；切页前保存旧页证据，新页重新取 cursor。涉及请求的复现用 `page.network(steps, { durationMs, urlIncludes })` 包住动作批次，失败回执仍保留 network 和已完成步骤，记录在用例 events 中。检查 `complete/bodyError/gap/dropped`，结束时读取当前页 logs 不能代替跨页取证；不自动重放失败或未知结果动作。

Locator 在派发前可等目标出现、启用或变为可编辑，受单次 timeout 约束；这是只读重查，不是失败后重复点击。同名目标立即消歧、旧 ID 不重绑，实际派发后的失败仍停止业务动作。仅触摸绑定的普通控件不接受 `click`，按 `TARGET_TOUCH_ONLY` 报未验证。

这份目录随工程维护，不依赖已安装的 Skill；需要 Node ≥ 22、项目预览服务和 Chrome CDP。测试前先完成工程 `pnpm verify`，不要在测试里启动/重启服务或发布。

本文件由 `interest-card-browser` 首次分发，之后随项目维护，记录命令、API、截图、恢复和安全规则。项目特例与当前测试计划写在同目录 `TESTING.md`；完整运行报告、截图和 session 不写入文档。

默认重点：按钮真实可用且有反馈、跳转到正确且可用的页面、截图没有错乱布局或不符合审核规范的图文。承接暂不作为通用强制门禁；例如答题类兴趣卡，答完后跳转能承接结果即可，不要求中途同步进度。

## 结构

```text
test/e2e/
  sdk.mjs                  page / locator / expect，调用本地 PCSDK CLI
  run.mjs                  发现、筛选、串行执行、报告
  runtime/pcsdk.mjs         项目内 PCSDK 入口，可独立调试
  runtime/lib/             CDP、嵌套 frame、Feed 注入、跳转和会话恢复
  tests/*.e2e.mjs           项目业务用例（自行新增，安装器不会覆盖）
  example.e2e.example.mjs   写法示例，不自动执行
  webgl.e2e.example.mjs     WebGL 环境、场景控制和截图示例，不自动执行
  E2E_GUIDE.md              项目内维护的通用注意事项
  TESTING.md               项目自有的补充约定和当前测试计划
/workspace/tmp/pcsdk-e2e/<run-id>/
  JSON 回执、会话、日志、PNG、HTML 和视觉复核清单
```

这套 E2E 是当前项目可持续维护的独立基座。`test/e2e/` PCSDK 套件一旦存在，SDK、runtime、业务用例和文档都直接在项目内维护，不再调用安装器、检查共享版本或覆盖更新。执行中若发现 SDK/runtime 不足，可修项目内基座；具有通用价值的修法可另行回补共享 Skill，但不因此重装当前项目。业务问题仍修业务源码，不在 SDK 中改 DOM、返回假成功或 mock 请求。
命令和 API 以本地 `--help`、实际导出及本指南为准；缺少本轮必要能力时才局部补齐、同步本指南并回归，不假定历史套件支持共享 Skill 的最新参数。已有信息可复用，不每轮重复检查。
运行产物默认写到 `/workspace/tmp/pcsdk-e2e/<run-id>/`，不进入工程源码；需要其他位置时显式传 `--output`。

## 编写与局部运行

把示例按真实页面改写到 `tests/cta.e2e.mjs`，导入改成 `../sdk.mjs`。每个测试显式 `page.open('feed'|'landing')` 并准备自己的起始状态，不能依赖前一个测试；个人页作品使用 `page.open('feed', { previewScene: 'post' })`，这里的 `post` 是宿主预览场景，不是 HTTP POST。独立 tab 不隔离服务端状态、账号或浏览器存储。

```bash
node test/e2e/run.mjs --list
node test/e2e/run.mjs --check --file tests/cta.e2e.mjs
node test/e2e/run.mjs --grep CTA --tag smoke --fail-fast
node test/e2e/run.mjs --report /workspace/tmp/pcsdk-e2e/<run-id>
node test/e2e/run.mjs --failed-from /workspace/tmp/pcsdk-e2e/<run-id>/report.json
node test/e2e/run.mjs --visual-from /workspace/tmp/pcsdk-e2e/<run-id>/report.json
node test/e2e/run.mjs --review /workspace/tmp/pcsdk-e2e/<run-id>
node test/e2e/run.mjs --review /workspace/tmp/pcsdk-e2e/<run-id>/visual-review.json --image 001/result.png --status passed --finding "结果页图文完整，无重叠或裁切"
node test/e2e/run.mjs --review /workspace/tmp/pcsdk-e2e/<run-id> --updates /workspace/tmp/review-results.json
node test/e2e/run.mjs --tag smoke
node test/e2e/run.mjs --tag smoke --screenshots failure
```

`--file` 相对本目录，`--grep` 为名称子串，`--tag` 精确匹配且每次只能传一个；多个筛选取交集，需要多个 Case 时使用共同 tag 或按文件/名称局部运行。重复参数和零命中都立即退出 2，不进入浏览器等待。`--check` 导入并预检选中用例，不打开浏览器，可提前发现 `waitForText([...])`、同页 `Promise.all`、用失败断言探测分支和明显缺少 SDK `expect` 等常见误用；断言封装在项目 helper 时该项只作预警。

`--file` 只加载目标文件；`--failed-from` / `--visual-from` 只加载报告引用的相关文件，再按名称或标签筛选。没有文件/报告范围时，需加载全套用例才能按名称或 tag 筛选。报告 `inventory.scope` 标明范围，`discovered` 仅计已加载用例，`unloadedFiles` 列出未加载文件，不估算其用例数；局部通过不代表全量通过。无筛选的 `--list` 保留全量发现校验。

局部开发运行可加 `--fail-fast`，首个 failed/blocked 后将后续选中项保留为 not-run，避免继续执行已无意义的长链；修复后先按报告给出的 `failedRun` 局部复跑，交付前必须去掉 `--fail-fast` 完成本轮整个影响集的功能回归，不默认无筛选全量。测试串行、每例独立会话、无自动重试；保留旧用例，不用排除旧失败换取局部通过。

默认运行等同 `--screenshots none`，先只检查功能。业务用例应在首屏、关键结果、目标页和长页底部等少量关键状态显式调用 `page.screenshot({ path })`；即使 none 不落图，报告也会记录哪些 Case 声明了关键图。本轮需要视觉验收时，功能通过后执行报告返回的 `--visual-from <report.json>`，只以 explicit 模式复跑这些视觉 Case；旧报告没有视觉声明元数据时才按原筛选条件加 `--screenshots explicit`。新报告明确没有声明时，按 `visualGuidance` 补关键图声明并重跑受影响功能用例，不重复执行没有截图的视觉复跑。不要默认使用 `all`，也不要为中间每次 click/wait 留图。

视觉复跑按“文件 + Case 名 + 截图 path / checkpoint 名”继承原报告要求，无名截图按次数匹配。缺图时摘要与 `--review` 列出 `missingVisualEvidence`，即使已产出的图片全部通过，`completionGate` 仍为 `visual-evidence-missing`；继续复跑也保留原要求，不因分支改变或少图而降低门禁。

验收范围默认 `--visual required`：首次交付、可见变化或影响不明均保持它。仅非首轮确认无可见变化时，可用 `--visual not-required` 并在交付说明依据；它不改变截图策略，不把 `visualStatus: not-run` 改成 passed，已有图片仍需复核。功能通过且本轮不要求视觉、也无待复核图片时，`completionGate: complete` 只表示本次选中范围完成。`--failed-from` 继承原报告要求，`--visual-from` 始终要求视觉复核；不直接修改旧报告来解除门禁。

### 非首轮按影响面执行

1. 先确定本轮受影响 Case；已有覆盖且预期不变就复用，预期变化就同步改脚本，新增行为或缺陷修复才补最小用例。
2. 用 `--file`、`--grep` 或 `--tag` 只跑受影响 Case，默认 `--screenshots none`；可见变化再复核同范围关键图。
3. 项目已有 PCSDK 套件后不再处理安装或更新；测试脚本有变化才运行对应测试 `--check`，用例名称/tag 有变化才 `--list`。
4. 共享改动补相邻主路径；只有影响不明、出现范围外回归信号或明确要求时才全量。无预览影响可跳过并说明依据。

不删除旧覆盖、不弱化断言；局部通过只汇报本轮检查范围通过。

发现阶段检查完整 `tests/` 的文件结构：错误的 `.e2e.*` 后缀和符号链接仍会报错；空文件和导入错误在其被加载时报告，无筛选 `--list` 检查全部文件，不静默漏掉。辅助文件不要命名为 `.e2e.mjs`。首轮或测试脚本有变化时先对相应范围 `--check`，再执行最小相关 Case；正常执行也会做预检，不必另跑重复命令。报告列出已加载/选中用例及未加载文件，所有选中用例预先记为 `not-run`，中途失败不会从报告消失。顶层仅注册测试，不在导入阶段操作页面。每例默认限时 120 秒，可用 `--test-timeout-ms` 调整（最多 600 秒）；超时后停止后续用例，保留现场，不自动重跑。

## API

- `test(name, { tags: ['smoke'], writes: false }, async ({ page }) => {})`；可省略 options。
- `page.open('feed'|'landing', { previewScene?: 'feed'|'post' })`；个人页作品显式传 `previewScene: 'post'`，普通 Feed 可省略或传 `feed`。scene 只决定 Feed 宿主，落地页 URL 不携带 `preview_scene`；`page.follow('宿主 CTA')` 才验证真实入口，独立打开落地页不能替代。
- `page.open('landing', { readyText: '工具箱已就绪', timeoutMs: 30000 })`：打开后等待本项目真实业务文案，再采首屏图；统一放在项目 helper 中复用，不依赖固定 sleep 或 SDK 猜 loading 文案。
- `page.checkWebgl()` 复用 `doctor` 检查项目 WebGL 环境；context 不可用时直接启用 SwiftShader，并仅在受管浏览器空闲时自动重启，不计为业务断言；无法验证真实 context 时 blocked。
- `page.getByRole('button', { name: '完整标签' }).click()`；自定义可点击 View 也可以被 PCSDK 识别为控件，以真实快照为准。
- 标签由标题+提示拼接时可用 `{ name: '标题', exact: false }`，也支持 `{ name: /^标题/ }`；字符串默认精确匹配、归一化空白，重名仍拒绝。`snapshot.controls[].label` 才是控件名，不用 `.text`，不在测试代码中硬编码会变化的短 ID。
- `page.getByRole('textbox', { name: '昵称' }).fill('测试昵称')`；`expect(locator).toHaveValue('测试昵称')`。
- `page.getByControlLabel('完整控件标签')` / `page.getByTestId('submit')`：前者按控件 label，后者按控件的 `data-testid`。重名用 `.nth(0)`，只在已确认顺序时使用。
- `page.locator('完整标签或当前 @ID')` 保留原用法，不是 CSS/XPath locator。`page.getByText('控件标签')` 也是控件标签定位，动作与 `toBeVisible()` 使用同一控件集合；不查询任意 DOM 文本。纯正文结果用 `expect(page).toContainText('业务结果')`。这套 API 是 Playwright 风格，不是完整 Playwright/ARIA 可访问名称算法。
- E2E 与 CLI 都在超时内等待控件出现、启用和可编辑；点击在绑定文档中滚动、检查稳定与遮挡，并在派发前复核。只有明确 `not-dispatched` 才重做准备，已派发/未知结果不重放；`@ID` 节点替换立即失败，不偷偷改点同名节点。CLI 标签可重新解析同一文档内的替换节点，E2E 一旦绑定 ref 同样保持该边界；跨文档/路由变化需重新观察。
- `expect(page).toContainText('操作后的特有结果')` / `.not.toContainText('加载中')` / `.toHaveRoute('pages/detail/index')`。
- 随机结果断言用 `expect(page).toContainAnyText(['神品', '稀有', '普通'])`；只需等待多个允许状态时用 `page.waitForAnyText(['处理中', '已完成'])`。`page.waitForText()` 只接受一个字符串，传数组会立即报错，不会把数组拼成逗号文本后等待超时。不要对未 `await` 的 `page.snapshot()` 做 `JSON.stringify`，也不要因为随机断言难写就删除结果断言。
- 条件探测只读取一次 `const current = await page.snapshot()`，再检查 `current.text` / `current.controls`；不要用预期失败的 `expect(...).catch(() => false)` 做分支。首次已派发 CLI 命令或断言失败后只能调用 `snapshot`、`logs`、`inspect`、`screenshot` 取证或 `close` 清理，其余调用会以 `PRIOR_OPERATION_FAILED` 立即停止；未派发写入的 locator 校验失败可修正定位后再操作。
- `expect(locator).toBeVisible()` / `.toBeEnabled()` / `.toHaveText('完整标签')`。文本断言为可读业务正文，不能据此判断颜色、遮挡或滚动位置。
- `page.waitForText('完成', { timeoutMs: 60000 })` / `page.waitForAnyText(['成功', '失败'])`；`page.scroll('down', 600)` / `page.scroll('bottom')`。滚动结果含 `moved`、`atBoundary` 及 `scroll.before/after/requested/maximum`，用于确认真实容器位置；正文存在不能单独证明已滚到可见区域。
- `page.locator('@画布ID').tap(0.25, 0.75)`；先根据截图定位，普通控件不用坐标。
- 连续且无需分支的稳定步骤用 `page.run([{ op: 'click', target: '开始', expect: '第 1 题' }])`：默认一次 CLI 执行并在失败时返回 `failedStep`、`phase` 和现场；条件分支、外部写入和未知结果边界仍拆开。`all` 模式为保留每步截图会逐步执行。
- `page.snapshot()`、`page.logs()`、`page.inspect(['.primary-button'])` 返回现有 CLI 证据。
- `await page.screenshot({ path: 'toolbox-ready.png' })` 主动截取当前 owned tab 视口，返回 PNG `Buffer` 并登记报告；省略 path 自动命名。路径相对本用例产物目录，也可用该目录内绝对路径，不覆盖旧文件、不接受路径越界。仅支持 PNG 和 `fullPage:false`，不能把嵌套预览当成长页截图。`none` 模式返回 `null` 且不调用截图。
- `await page.checkpoint('result', { screenshot: false })` 只记业务节点，不计为断言；`screenshot:true` 额外附图。省略该选项时，仅 `all` 自动附图，其他模式只记录事件；none 始终不附图。

所有异步 API 都必须 `await`，不要 `Promise.all` 操作同一页面。断言失败或截图失败不会重放前一动作。动作成功不等于业务通过；测试至少有一条 `expect` 才能功能通过，仍需审核断言是否真的覆盖业务。

用例返回时仍有 SDK 操作未完成会记为失败，不能用后台 Promise 隐藏失败。`page.run` 会先校验全部步骤再执行；除 `all` 逐步截图外，同一批次只启动一次 CLI。定位失败会在报告中附查询条件和当前文本/控件，先按现场修正完整标签、`exact:false` 或 `nth`，不要盲目重跑或放大全局超时。报告记录每例耗时、CLI 调用数及观察到的控件/是否操作，用于发现未点入口；`operated` 只表示动作已执行，不是业务通过，且清单不包含从未到达的页面状态。

失败摘要直接包含失败命令、条件与最后观测；`--report` 可传 run 目录或 `report.json`，只读报告并返回当前 run 的 `artifacts`、`completionGate` 与 `nextCommands`，不打开浏览器。视觉复跑后以新摘要里的 `artifacts.screenshots` 为准，不回读功能 run 的空截图清单。普通失败会直接给出 `nextCommands.failedRun`，按“文件+名称”精确选择上次 failed/blocked/not-run；用例被删或改名会报错，不静默漏项。未知写入或超时不会给自动重跑命令，须先人工核对现场。`--grep` 是普通子串，不接受 `A|B` 正则。修复后先局部复跑，最终再跑必要的共享主路径。

截图和 session 关闭失败分别输出 `captureError`、`cleanupError` 与 `sessionFile`，不覆盖原业务 `error`。用例超时会取消已启动的 CLI；取消不证明已派发动作未生效，仍保留未知结果和 session，禁止自动重放。

超时硬终止可能留下浏览器 tab 和 `<sessionFile>.lock`。恢复前先确认锁内 PID 已退出，仅删除该 session 的残留锁，保留 `session.json`；再用共享 CLI 的 `snapshot` / `inspect` 核对现场；若 session 记录未知写入，按实际结果 `reconcile applied|not-applied`，之后才能显式选择重跑或关闭 session。不要自动删锁重试；进程仍存活或结果不明时保持阻塞。

## WebGL E2E

WebGL / Three.js 项目使用同一套项目 E2E，可用 `--tag webgl` 局部执行。先 `page.checkWebgl()`，再打开实际场景，核对 Canvas 可见、场景控制按钮反馈、正常跳转和切页返回后的渲染，并在首帧、操作后、返回后留图。Canvas 存在、context 可用、文案变化均不能证明模型已绘制，必须看原图确认无黑屏、空白、裁切或 UI 遮挡。

无 GPU 沙盒复用现有 SwiftShader 适配；检测到 WebGL 工程但 context 不可用时自动启用。`page.checkWebgl()` / `doctor` 只在受管浏览器空闲时自动重启；有其他业务页时标记 blocked，不关闭他人页面。浏览器重启后使用新会话继续。不要改业务源码添加 H5 占位、假模型或降级画面来通过测试。OpenCard 按其交互约束测试场景外按钮，不为验收给 Canvas 增加 touch/pointer；落地页已有合法画布交互才使用 `.tap()`，不把点击回执当作拾取成功。预览通过仍不代表真机 GPU / Lynx 验收通过。

## 截图复核

关键图复跑后读取 `screenshots.json` 中的原图清单，batches 仅按用例归组。`report.html` 只是本地浏览索引。按审核规范逐图检查：

`batches` 是二维数组（`batches.flat()` 得到图列表），不是带 `screenshots` 字段的对象。自动截图策略和显式 `page.screenshot()` 分开：

| `--screenshots` | 自动留图 | checkpoint 默认行为 | 显式 screenshot / checkpoint 附图 |
| --- | --- | --- | --- |
| `none`（默认） | 不截，包括失败图 | 只记节点 | 全部禁用，screenshot 返回 null |
| `explicit` | 仅测试中显式请求 | 只记节点 | 允许 |
| `failure` | 仅失败/受阻用例结束截图 | 只记节点 | 允许 |
| `all` | 每步及每例结束截图 | 记录并附图 | 允许 |

默认 `none` 保留操作、断言、日志、节点和失败摘要，不产生 PNG。本轮需要视觉验收时，功能通过后以 `explicit` 局部复跑，让测试中显式声明的关键截图落盘；失败排查用 `failure`，只有确需每步过程证据时才用 `all`。checkpoint 不等于截图，更不等于断言通过。以上开关作用于项目 SDK，不会拦截业务测试自行启动的其他截图工具。超时或未知结果时仍遵守现场恢复规则，不为截图重放操作。

不自动删旧证据；默认产物位于 `/workspace/tmp/pcsdk-e2e/`，不进入工程源码。纯功能运行不能替代首次交付要求的视觉检查；关键图至少覆盖首屏、关键结果、目标页和长页底部，不截重复等待态和无业务变化的过渡帧。意外采到的 Loading、动画中间帧或未稳定过渡态不能登记 passed；除非用例专门验证该状态，否则应在业务稳定后重截关键图。

1. 图文对比度、文字是否可辨识，不把正文存在当作对比度合格。
2. 图片/文字完整性、按钮截断、重叠、遮挡和底部固定区；长页需滚动取图。
3. 布局与间距是否合理自然，保留舒适的内容间距和边缘留白，避免过于拥挤，或内容挤在一侧、另一侧出现不自然的大片空白；合理留白无需刻意填满。
4. 点击前后是否出现承诺的功能反馈；失败、加载和结果态是否完整。
5. 跳转目标是否空白、加载失败或与功能描述不符；需要完成态承接时，结果是否符合业务约定。
6. WebGL 实际场景是否绘制、控件是否遮挡场景、模型或画布是否错误裁切；黑屏先区分环境问题与业务渲染问题。

需要视觉验收时，等本批测试与截图完成后：

1. **并行读原图**：从 `--review` 的 `pendingBatches` 取图，相对路径按本次 run 目录解析。Agent 在同一轮并行调用读图工具，可跨用例合批，按工具容量分批；不支持并行时才串行。
2. **分别给出结论，再批量登记**：根据本批并行读图结果，为每张图给出独立结论，无需串行重读。将每张图的 `image/status/finding` 写成 JSON 数组，用一次 `--updates` 原子提交结论；`image` 保留清单中的精确相对路径。不能复制同一 finding 代填。
3. **最终复核**：执行不带更新参数的 `--review`，确认本轮验收完成。

只并行读图；测试中的同页动作仍串行，不并发执行同一份报告的 `--review` / `--updates` 写入，也不直接修改复核产物。单图补充或本地不支持批量登记时，用 `--review --image <相对路径> --status passed|failed|blocked --finding "<具体结论>"` 逐图登记。

`--review` 可传 run 目录或 `visual-review.json`，汇总会给出 `remaining`、`pendingBatches`、`updatesTemplate` 和 `nextPendingImage`；无更新参数时，只有功能通过且满足本轮视觉要求才退出 0，逐图通过不能覆盖功能失败。登记操作同步 `report.json`、`screenshots.json` 与 HTML；登记成功不等于整轮验收通过，最后仍需无更新参数复核。批量更新有一项路径、状态或 finding 无效时整批不写。读不到图标 blocked，失败修复后跑受影响用例并复看新图。有图时初始 `visualStatus: pending`；没有截图时为 `not-run`（视觉未执行），绝不等于视觉通过。截图模式写入 `screenshotMode`，不把截图数量当覆盖率。最终视觉交付必须同时引用功能报告和已完成的视觉复核。

修复后产生的是新 run、新截图清单，旧视觉结论不自动迁移；只看部分图时其余仍 pending，不能按相同 route 或“同类中间帧”批量填 passed。不得凭 `006-click.png` 这样的编号猜它是哪个场景，应按清单里的用例/route/name 找图。后续源码又变更时，相关复核也需更新。

每例正常结束、断言失败或 blocked 时，runner 都会关闭该例 owned tab。测试超时或未知写入结果会保留现场并停止后续用例，此时按报告中的 session 观察和 reconcile，处理完成后再执行 `runtime/pcsdk.mjs close --session-file <path>`；不得盲目重跑。手动使用 runtime CLI 时，确认无需继续取证后也必须 `close`，它只关闭 owned tab，不关闭共享 Chrome。

## 安全与边界

- 涉及支付、删除、报名、保存、外部发送或线上写入的测试必须标记 `writes: true`；只有获得当前用户授权后才能加 `--allow-writes`。该标记是用例作者声明，不是自动副作用识别器。
- `ACTION_RESULT_UNKNOWN` / 传输中断：停止后续用例，保留 session。用 `runtime/pcsdk.mjs snapshot --session-file <报告中的路径>` 观察，再按证据 `reconcile applied|not-applied`；不因超时重跑测试，不通过新 tab 绕过未知结果。
- `preview-bridge` 仅证明真实点击产生预览跳转信号和落地预览可读，不证明真机跳转、登录、隐私授权、支付或服务端落库。
- 需要服务端成功时使用现有 `runtime/pcsdk.mjs network` 在操作前监听，并核对真实业务响应/持久化；HTTP 200、空日志和文本提示均不能独立证明。
- 截图是当前 owned tab 的视口，不是全长页，也不等于 Lynx 真机 UI。报告保留 Feed 宿主和落地页，不裁掉宿主入口问题。
- JSON 对常见凭证和输入值脱敏，但截图/自由文本可能仍有敏感信息。使用测试数据，结果本地保留，不上传原始凭证、真实个人资料或 session 文件。
