# 千问号池

一个独立可移除的 DSH 左侧导航插件。入口打开主区域管理页，读取本机 keypool 网关的**动态账号队列**：逐行展示状态、并发、今日/累计 tokens 与余额估算，并支持新增账号、拖动或键盘排序、账号菜单启停/标记用尽/校准，以及原位编辑估算余额和查看/恢复“已归档”账号。顶部为两张全局汇总大卡（估算总余额、累计消费金额），其下经一条细分隔线依次是**独立筛选行**（今日/近7天/近30天＋账号筛选）、**三张范围摘要卡**、**消费金额柱状图**（可切换按消费金额或按 Tokens 用量显示比例）与**年度 Tokens 用量热力图**，均可按全部账号或单个账号（含归档账号历史）查看。

## 页面能力

- **页头**：左侧标题下方紧跟连接状态与本机网关地址，形成固定间距；右侧是固定尺寸的刷新和返回按钮。刷新文案在“刷新/刷新中”之间变化时不会推动旁边按钮。
- **汇总区**：两张全局大卡——左卡“总估算余额”（大号金额＋“估算”标签，次要行“当前可用账号 x / y”），右卡“累计消费金额”（大号金额，次要行“累计 tokens”，含归档账号历史）。余额沿用既有校准估算口径；任一账号缺价格时右卡为 `—` 并提示不可完整估算。无充值按钮、余额预警或重复余额卡；宽屏左右、≤640px 上下排列。两卡不受消费图表账号筛选影响。
- **消费金额柱状图**：位于两卡与年度热力图之间；两卡下方先是一条 1px 细分隔线（DSH border token，横向覆盖内容区，明暗主题一致），其下为两端分布的独立筛选行：今日/近7天/近30天 segmented 按钮组固定在行首，只显示「全部账号⌄/账号名」的账号按钮（不加 API Key 标签）推到行尾；筛选行下方才是三张所选范围摘要卡（消费金额＋CNY、API 请求次数＋次、Tokens），只合计当前范围＋本面板账号筛选并随二者联动；最后是「消费金额」图表卡，卡片头部保留标题并在右上角提供 **「消费金额 | Tokens」segmented 度量组**（`role=group` + 两个原生按钮 + `aria-pressed`，默认消费金额）与「按模型」切换（`aria-pressed`）：度量切换后柱高与堆叠段比例改按 Tokens 用量计算，Tokens 模式 y 轴使用 `K/M/B` 紧凑量级且不带 `¥`，卡片标题/`aria-label` 同步为「Tokens 用量」；三张摘要卡、两张大卡与 tooltip 行序不随度量变化。开启「按模型」后每个时段按实际计费模型堆叠、关闭恢复单色柱；范围/账号控件仍只在筛选行，不在卡片内重复；范围、按模型、度量与账号筛选均按视图偏好契约恢复/保存（见下方“视图偏好长期记忆”），范围/账号/度量切换本身不新增 dashboard 读取。窄屏筛选行自动换行、三卡沿用既有响应式堆叠，不溢出。柱只表示消费金额，柱色为 business-primary token；堆叠模式使用 DSH token/`color-mix` 的有限分类色板，图内不显示内联图例（单色/按模型切换前后卡片高度一致，模型名与颜色只在悬浮/聚焦详情中成对呈现），前 5 模型单独显示、其余合并中性色「其他」，颜色按整包模型名确定性分配并在范围/账号切换时保持稳定（模型名不区分大小写：以 `qwen4` 开头固定紫色 `#a855f7`，以 `kimi` 开头固定中灰 `#6b7280`；其余模型颜色不因该覆盖改变）；网关单桶按已知消费金额保留 top-12，极高模型数时 overflow 的金额/记录数会在「其他/未展开」中显式提示。今日日桶由可见小时重聚，未来 1～7 天记录跨天后小时/模型完整；超过保留窗口时卡头显示「部分未来时间记录超出小时保留窗口」而非静默显示完整；今日未来小时不画柱不补零，空台账显示真实零。悬浮/聚焦显示时间段、消费金额、Tokens、请求次数（含未定价记录的桶金额带尾随 `+`），堆叠模式下方追加各模型消费金额 + 总 Tokens（不再有输入/输出/缓存明细）、未计价状态与「其他」包含的具体模型明细（各模型带总 Tokens）；范围合计含未知价格时仅在消费金额卡以「含未知价格」tag 标记（金额不重复带 `+`）；单一 roving tab stop＋Left/Right/Home/End，范围切换为 `role=group`＋`aria-pressed` 原生 toggle 按钮（Tab/Enter/Space），弹层完整键盘；弹层/tooltip/右键菜单互斥，滚动/resize/刷新/卸载清理。旧网关缺 `usageSpending` 时仅面板内提示不支持，不渲染筛选行与三卡；中间版本缺模型明细时单色图表照常可用，「按模型」按钮禁用并说明原因；有模型金额但缺模型 Token 能力时只提示「当前网关未提供各模型 Token 明细」，不显示伪造 0；此时切到 Tokens 度量会禁用「按模型」并显示「按模型堆叠仅在金额度量下可用」的专门说明、降级为单色 Tokens 柱，已存的按模型/度量偏好都保持不变。数据契约见仓库 `docs/contracts/usage-spending-chart.md`。
- **年度用量热力图**：卡片紧跟汇总卡之后、工具行之前，间距沿用 16–20px。标题为“年度用量”（英文 “Annual usage”），右侧是带 DSH 药丸边框、hover/focus 和 chevron 的自定义账号选择器：默认“全部账号”，并列出全部动态账号（含归档账号，归档历史仍可选）；切换只重算本地模型，不发送 dashboard 请求，且该选择作为热力图账号偏好持久化（旧网关不写、不提示），与消费图账号筛选互不串联。网格为近一年按自然日的 53 周 × 7 日、共 371 个日期格，周日起始；月份标签在顶部，周一/周三/周五标签在左侧。53 列使用等宽自适应轨道，格子最小 12px、间隔 4px、圆角 3px，宽屏随卡片可用宽度放大，窄屏只有热力图容器内部横向滚动；月份、星期、网格和图例共用 gutter 与列几何，保持对齐。颜色只用 DSH 主题 token：空格使用交互背景，1–4 级按当前所选范围**非未来日期最大日 tokens** 的 25%/50%/75% 分档，由 business primary 与 card fill 的递增 `color-mix` 生成；图例只保留“少/多”和五级样例，不写死 hex/rgb，不引入第三方依赖、不轮询、不额外请求。
  - 账号选择器不使用会产生系统白底的原生 `select/option`。按钮通过 `combobox/listbox/option` 语义打开插件内 fixed 弹层：宽 208–240px、6px padding、34px 选项、DSH medium/small 圆角、menu/elevation/business token 与选中 check；优先按钮下方，空间不足向上，viewport 留 8px 边距，最大高度 320px 且长列表内部滚动，打开和键盘移动时活动项自动滚入可视区。支持鼠标 hover/点击、Enter/Space/方向键、Home/End、Escape 和自然 Tab，选择后回焦按钮；点击外部、页面/内部滚动、resize 或卸载会关闭并清理监听，与热力图 tooltip 和账号右键菜单互斥。
  - 不再在卡片左上角常驻年度合计或单日详情。鼠标进入格子后，指针附近出现跟随的小型浮层，按“消费金额 → Tokens → API 请求次数”的顺序显示字段（日期作为标题）：网关声明支持日消费金额（`usageHeatmap.costSupported: true`）时首行为当日消费金额，完整计价显示 `¥12.34`，含未定价记录时金额带尾随 `+` 并紧附“含未知价格”说明，真实零消费显示 `¥0.00`，旧网关缺字段时省略该行而其余字段顺序不变；其后依次为格式化 Tokens 与请求次数。未来日期只显示“未来日期，暂无用量”，不伪装成零用量或零消费金额。网关声明按模型明细（`usageHeatmap.modelBreakdownSupported: true`）时，日合计之后紧接着一个紧凑模型区，直接复用消费金额柱状图的分区与明细样式：一行「模型消费金额」区头（上边 0.5px 分隔线，**没有右侧 `tokens` 列标签**），随后每个模型两行——第一行模型名（单行省略，名称前带与消费图一致的模型色块）与消费金额（未计价模型为 `¥0.00+`），第二行是消费图同款 11px/16px `Tokens n` 明细（左缩进 13px）；最后是中性「其他」行，形状与普通模型行相同（当日金额/Tokens 减去已列模型，涵盖超过 12 个模型与模型名不可读的余量）。不再展示输入/输出/缓存明细；模型列表按消费金额取前 12，键盘 `aria-label` 与可见内容同序。模型浮层宽 `min(256px, 100vw-16px)`，高度按实际行种类累加：基准 17px、普通行 18px、Tokens 明细行 16px、区头 18px + 8.5px（4px 上外边距 + 0.5px 分隔线 + 4px 内边距），上限 `min(400px, 100vh-16px)`；每个模型占 34px，因此 4 行日合计 + 8 行模型（387.5px）仍是自然高度，9 行模型起（421.5px）以及满量 12 模型 + 其他（557.5px）都会超过上限而进入内部纵向滚动并把 `pointer-events` 切到 auto（移入浮层不关闭、移出后再关闭），绝不撑出视口、不改变年度卡片高度。消费金额浮层仍按 89px（含未知价格时 107px）固定高度参与视口夹紧；浮层使用 fixed 定位、DSH menu/elevation token，不被内部滚动容器裁剪；靠近 viewport 右侧/底部时换向并夹紧，离开格子、页面/内部滚动、窗口 resize、切换账号或刷新数据后关闭。每个日期格保留 `dateTime` 与含日期/消费金额（旧网关省略）/Tokens/请求次数（网关声明能力时再追加同一份模型列表）的 `aria-label`，字段顺序与浮层一致，不设置会与自定义浮层重复的原生 `title`。
  - 网格只有一个 roving Tab 停靠点（默认当前日）；左右移动一周、上下移动一天，星期日向上和星期六向下不跨周包裹，Home/End 到已发生范围起止。未来日期明确弱化且不可聚焦；键盘聚焦格在格子附近显示同一详情，鼠标点击不会留下失效的焦点浮层，聚焦格有 business primary 的 focus-visible 轮廓。无点击跳转、无 modal。
  - 旧网关缺失 `usageHeatmap` 时只显示“当前网关未提供年度用量”；未连接/数据异常时只显示对应必要状态，不绘制伪造的 371 个零格；新网关没有用量时正常显示完整空网格。刷新后若所选账号仍存在则保留选择，否则回退“全部账号”。
- **工具行**：汇总下方左侧是“账号队列 / 已归档”两个视图标签（英文 `Account queue` / `Archived`；归档视图空态“没有已归档的账号。”），右侧是“添加账号”按钮；“添加账号”表单只在账号队列视图出现。所有按钮使用一致高度、间距和必要的最小宽度。
- **账号行**：使用明确的 CSS grid 固定区域与列，账号名/key 末四位、状态标记、并发、今日 tokens、累计 tokens、估算余额各自对齐，数字使用 tabular-nums；常用管理动作不再常显，所以行内没有操作按钮和空白动作列。归档账号同样使用右键菜单。所有队列/状态标签（`使用中`、`优先`、可用/冷却/禁用、`余额用尽`）共用同一条基类并统一为**完全相同的紧凑固定尺寸**：56px 宽、20px 高、内容居中，10px 字号、左右 2px 内边距、标签内 3px 间距和 5px 圆点；状态区固定 6px 间距且不换行，因此每行第 1 个标签左边缘一致，第 2 个标签都从 56+6=62px 开始，单标签行也不会偏移。此前的根因是标签宽度按文案长度增长（`使用中` 比 `优先` 宽），已彻底移除；56px 贴近原 `使用中` 的宽度，因此其它标签向它对齐而不是把中文标签整体放大到最长英文。桌面 state 轨道仍为 148px、identity 仍为 140px：两标签只用 56+6+56=118px，剩余 30px 是尾部空白，第一列起点和统计列都不移动，行总宽 952px 与 1160px 断点不变。统计三列各留 116px 下限（stat 轨道 380px），因此 15–16 字符的千分位 tokens（如 `量级值`）**不折行**、`white-space:nowrap` 生效、极值超出时省略号截断而不压到邻列；宽度压力由名称列吸收，名称超长时同样以省略号截断（`text-overflow:ellipsis`）。估算余额为负时只显示数字本身与「估算」徽标，**不再有行下的小字说明**。为保证已知英文都能放入 44px 文本预算且不依赖裁切，英文 `status.cooldown` 由 “Cooldown” 精简为 “Cooling”、归档 pill 由 “Balance exhausted” 精简为 “Empty”；中文仍为 `冷却` / `余额用尽`，视图标签仍是 “Balance exhausted”。
- **操作结果提示（toast）**：保存/清除校准、启用/停用、拖动或键盘排序、恢复归档、标记用尽、添加、编辑、删除账号等所有操作的成功与失败，统一显示插件页面内的轻量 toast：完整显示 2000ms，再用 240ms 的 opacity 过渡淡出并移除。它是 `pointer-events:none` 的非阻塞提示，没有按钮、不是 modal，不参与布局（页面 `position:relative`，toast 绝对定位于顶部居中并限制最大宽度）；背景、阴影、边框和文字都使用 DSH 主题 token。成功用 `role="status"`，失败用 `role="alert"`，并带 `aria-live`/`aria-atomic`。连续操作产生新 toast 时替换旧 toast 并从 2000ms 重新计时；刷新不会清除 toast；卸载时清理全部计时器；`prefers-reduced-motion` 下取消淡入淡出过渡，但计时与移除逻辑不变。网关连接/数据异常提示不属于操作结果，仍是页头下方的连接通知。
- **账号菜单（无可见入口）**：账号卡片（含归档账号）右键弹出插件内 `position: fixed` 菜单，按鼠标位置显示并限制在 viewport 内，不会被滚动容器裁剪。聚焦卡片后 Enter/Space 打开同一菜单；支持 Shift+F10 / ContextMenu 键打开、方向键/Home/End 导航、Enter/Space 执行。点击外部、按 Escape、切换视图、执行动作、页面滚动或窗口 resize 后关闭；键盘关闭和执行动作后焦点回到触发卡片，外部 pointer 关闭不抢焦点。菜单容器 `role="menu"`，项目为 `button` + `role="menuitem"`。输入框内右键保留浏览器原生编辑菜单，便于粘贴，输入框内的 Enter/Space 也不会打开菜单。菜单本身只有动作项，没有可见说明文字。
  - 队列账号菜单：启用/停用、标记用尽、编辑账号（改名/换 key）、校准余额、删除账号；已有校准时额外显示“清除校准”。
  - 已归档视图的菜单按原因区分：**余额用尽**行提供“恢复到号池”，**禁用**行提供“启用”（两者都回可用队列队尾），再加编辑账号（改名/换 key）、校准余额、删除账号；已有校准时额外显示“清除校准”。两标志同时为真时按“余额用尽”显示与操作。
  - 队列与已归档两个视图严格对应网关的两个分区：账号队列只列 `enabled && !archived`，已归档列 `!enabled || archived`；行内徽标 `!enabled && !archived` 显示“禁用”，`archived` 显示“余额用尽”。
  - 校准余额与清除校准是**纯本地操作**（只读写 localStorage），网关未连接、数据异常或暂时不可写时仍可打开并保存；只有一次写操作进行中才禁用。启用/停用、标记用尽、恢复、编辑与删除仍要求状态就绪且无其它写操作。
  - 所有写操作沿用统一的保存中防重复，操作结果统一用页面内 toast 提示。
- `使用中` 和 `优先` 都是网关给出的**纯队列位置**：当前可选账号队列第 1 个显示 `使用中`（`active`），第 2 个显示 `优先`（`preferred`）；仅 1 个可选账号时只显示 `使用中`。排序、启停、归档或冷却变化后，下一次刷新立即反映，不需要真实请求。旧网关若把两个标志放在同一账号上，仍只显示 `使用中`。
- **拖动排序**：鼠标/触屏从行首把手按下并移动超过 4px 后进入拖动。指针捕获在按下瞬间就落在不会被 React 重排移动的页面根容器上（不是把手或账号行），整个手势稳定；窗口外松开也能收到 pointerup。拖动期间使用与账号卡**等宽等高**的 fixed 浮动副本实时跟随指针（不缩放、`pointer-events:none`、prominent 阴影与 business 描边标出层级），原卡片在原位留空并退出无障碍树和 Tab 顺序；不使用浏览器原生 HTML5 拖影。**拖动期间真实 DOM 行顺序保持稳定**：指针跨越其他卡片中线时，仅为每行计算目标槽位并写入绝对值 `translateY`（约 150ms CSS transition），兄弟卡片连续上下滑动、反向可中途改向，不重排 DOM、不触发 dashboard 重渲染，也不读取已 transform 的 rect 参与下一次命中。drop 时才把预览顺序一次性提交为真实 DOM 顺序，并在布局阶段（绘制前）清除 preview transform，因此落点与预览位置无缝、不会先跳后补；拖动过程中不写服务端。松开后浮动副本用约 170ms 平滑落到目标槽位，再**一次性**提交完整非归档 ids 顺序；只有把手是拖动源，行内不再有上移/下移按钮，点击（未达阈值）不进入拖动也不提交；保存中禁止重复写操作；失败恢复服务器顺序并用 toast 提示。拖动成功后在刷新返回前，行顺序、`使用中`/`优先`标记和蓝色活动边框会立即按乐观顺序切换。Escape、pointercancel、稳定根容器上的指针捕获真正异常丢失、窗口失焦或组件卸载会立即清理浮动节点、占位、transform/transition、监听器与计时器且**不保存**；pointerup 后浏览器隐式释放捕获不属于异常丢失，不会取消归位和保存。拖动中 event.buttons 异常（如在窗口外松开但未收到 pointerup）会结束手势，避免幽灵拖动；连续快速拖动不残留上一轮状态。`prefers-reduced-motion` 下取消位移动画但仍可排序；拖动接近列表上下边缘时提供轻量滚动。
- **键盘排序**：聚焦卡片后 Alt+↑ / Alt+↓ 把该账号上移/下移一位，并同样提交完整活动顺序；只在账号队列视图、网关就绪且无写操作进行中时生效，到了队列首/尾不发请求。它与拖动共用同一乐观顺序和失败恢复规则。
- **原位校准**：账号菜单选择“校准余额”后，不展开卡片下方表单，而是在原有估算余额数字的位置直接出现 number 输入框，自动聚焦并全选。初始值优先取当前显示的估算余额（两位小数，可正可负）；没有可用估算时退回本地已保存校准的余额，否则为空。Enter 或 blur 时保存；空值、非数字、NaN/Infinity 与超出 `−1,000,000 … 1,000,000` 的值不写入（**负数在范围内是合法校准**，平台已欠费时直接输入负数），编辑器保持打开并在原位显示错误。点击其他操作（刷新、切换标签、拖动/键盘排序、添加账号、打开菜单、返回关闭面板）前都会先尝试保存一次，且一次操作只保存一次、不重复触发 dashboard GET；用户按 Enter 或 blur 时的字段校验错误继续在输入框原位显示，而这些“其他操作”遇到非法草稿时会关闭编辑器并用 toast 提示错误，返回按钮同样先保存。保存时间取保存动作当下，仍沿用原有 localStorage schema、`calibration` 重复查询参数与网关 `calibrationCostCny` 重算公式；保存成功后由下一次 dashboard 返回值重新计算，不直接强改显示数字。保存成功的 toast 不会被紧接着的快速刷新清除；若数值合法但保存本身失败（例如浏览器存储不可写），编辑器保持打开并保留草稿，失败用 error toast 报告且不留下原位 inline 错误；“清除校准”仍走原有 `clearCalibration`，成功/失败同样用 toast 报告。
- **添加账号**：“添加账号”表单只有名称和 API key 两个必填字段，key 默认密码掩码、可显示/隐藏；成功后清空，明文 key 不写入浏览器存储、日志或反馈。表单两列在 900px 及以下降为单列；“取消/添加”按钮行固定右对齐并允许换行，与上方字段或校验错误之间保留 16px 上间距（错误自身的上间距不叠加），按钮间距 10px；显示/隐藏 key 按钮不随长 key 或窄屏被压缩。表单本地的 name/key 格式校验错误仍在原位显示；服务端接受或拒绝（含网络失败）的结果由父组件用 toast 提示，不在表单内重复显示成功段落。
- 管理写请求统一带 JSON 头与 `X-KeyPool-Admin: 1`，`credentials: "omit"`，有保存中、防重复；成功与失败都用 toast 报告；失败不把乐观状态伪装成成功。
- **视图偏好长期记忆**：消费图范围（今日/近7天/近30天）、是否按模型堆叠、柱状图度量（消费金额/Tokens）、消费图账号筛选、热力图账号筛选五项在重开面板、刷新页面、**完整重启 DSH** 后恢复；两个账号筛选互相独立，不串联。偏好由网关持久化（dashboard 附带字段 `viewPreferences` + `PUT /api/admin/view-preferences`），**不使用 localStorage**：DSH 桌面壳以 `--port 0` 启动 Web GUI，重启后端口变化，按 Origin 隔离的 localStorage 会丢失。DSH 桌面渲染进程的真实来源是 `dsh-app://app`，网关对本路由只做精确窄例外（该唯一路径的 GET/PUT/OPTIONS），其余桌面路由仍 403。恢复与首个快照同一帧生效，不会先画默认再闪回；只在用户真正修改时保存，恢复/刷新/重连都不写，与已存值相同的选择不重复写；保存的账号被删除时仅该图表回退“全部账号”，归档但存在的账号沿用现有可选语义；`spendingByModel` 的已存偏好与渲染状态分离——缺模型明细的中间版本网关只降级渲染并禁用开关，之后改范围/账号仍写回原 `true`，能力恢复后重新显示堆叠；`spendingMetric` 与按模型独立降级：缺逐模型 Token 能力时 `tokens`+按模型两项存储值都保留，渲染降级为单色 Tokens 柱；写侧能力协商——只在网关回显确实含 `spendingMetric` 键时才写该字段，旧网关（四字段回显）下度量仅本页面会话有效、其余四项照常保存且不报错；每次写有 5 秒超时并 abort，网关挂起不会永久卡住串行写队列。读到损坏/旧版本/越界文档时回退默认且不破坏页面；旧网关缺该字段时完全不写，热力图等其它功能不受影响；写失败对页面零影响，每个面板最多一次“视图偏好未能保存”的轻量 toast。契约见仓库 `docs/contracts/view-preferences.md`。
- 已归档视图含两类行：**余额用尽**（`archived`）可“恢复到号池”，**禁用**（`!enabled && !archived`）可“启用”，两者都回到可用队列队尾；两类行都可查看、校准、编辑与删除（删除需两步确认），并共用拖动把手与 Alt+↑/↓ 排序，经 `archived-order` 端点持久化已归档分区顺序（禁用与余额用尽共享一个顺序）。行内「余额用尽」徽标仍只表示归档原因。
- **编辑账号**：与“添加账号”共用同一表单（名称 + API key，key 始终 `type=password`、可显示/隐藏）。进入编辑时名称预填、key 留空并以占位“留空表示不修改当前 key”说明；只改名称或只换 key 都只提交被填写的字段，两者都没改时在表单内提示且不发请求。换 key 后网关按“新 key 未验证”重置该账号冷却与鉴权计数，保存成功后刷新即反映新的 key 末四位。
- **删除账号**：活动卡与归档卡都有，属破坏性操作，采用**同菜单两步确认**——第一次点击把菜单换成“确认删除”（危险色）与“取消”，不发请求；确认后只发一次 `DELETE`，成功刷新并提示“账号已删除，历史用量仍保留在统计中”，失败保留该行并提示。删除只移除配置与队列成员，网关仍保留该账号的历史用量：顶部两卡与两个图表的“全部账号”合计继续包含它（dashboard 的 `retiredAccounts`），但队列、归档页与图表账号选择器不再列出它。

## 与网关的约定

### 读取仪表盘

`GET http://127.0.0.1:8788/api/admin/dashboard`，`Accept: application/json`，`credentials: "omit"`，5 秒超时。每个已保存校准附加一个重复查询参数：

```text
?calibration=account-1a2b,2026-11-19T08%3A00%3A00.000Z
```

参数值是 `<account-id>,<ISO timestamp>`；任意动态账号 id 都支持。没有校准记录时不带该参数。账号顺序即网关优先级顺序，插件不会只为三个固定 id 建卡片；未连接时显示三个固定账号的未知占位。

响应字段：

- `asOf` 为有效 ISO 时间戳；`accounts` 数组顺序为**可用队列顺序再接已归档分区顺序**（禁用与余额用尽共用 `archived-order` 的顺序），插件据此把账号分到两个视图。
- 每个账号在 `id`、`status`（`available`/`cooldown`/`disabled`）、`concurrency`、`usage`、`totalCostCny`、`calibrationCostCny` 之外还带 `name`、`keySuffix`（仅末四位或短 key 的等长星号）、`enabled`、`active`（当前可选队列第 1 个，最多一个）、`preferred`（当前可选队列第 2 个，最多一个）、`archived`、`archiveReason`（`exhausted` 或 null）、`archivedAt`。`active` 与 `preferred` 互斥，仅 1 个可选账号时只有 `active`，没有可选账号时两者均为 false，归档账号两者均为 false；旧网关缺省这两个字段时插件按同一队列位置规则推导。
- `retiredAccounts`（可选增量）为已删除账号的累计历史 `{ id, name, totalCostCny, totalTokens }`：只用于顶部两卡与图表历史，不进 `accounts`、不进队列/归档页/账号选择器；`totalCostCny` 在存在未定价记录时为 `null`。`usageHeatmap.days[]` 与 `usageSpending.days[]/hours[]` 的 `accountId` 允许取活动/归档账号 id 或 `retiredAccounts[].id`。
- `usageHeatmap` 为年度热力图数据（契约见仓库 `docs/contracts/usage-heatmap.md`）：`timeZone` 固定为 `Asia/Shanghai`；`endDate` 是网关处理请求时的上海自然日，`startDate` 为 `endDate` 所在周的周日再向前 52 周，`gridEndDate` 为该周周六，网格固定 53 周 × 7 日共 371 格。`costSupported` 为新网关必须为 `true` 的能力标志，表示每行带日消费金额；`modelBreakdownSupported` 为新网关必须为 `true` 的每日按模型明细标志，表示每行带 `models[]`。`days[]` 每项为 `{ date, accountId, tokens, requests, costCny, unpricedRequests, models[] }`：`date` 严格为 `YYYY-MM-DD` 且落在 `startDate...endDate`；`accountId` 必须是当前 `accounts` 中存在的动态 id；`tokens`/`requests` 为非负安全整数，零 tokens 但有请求的记录也保留；`costCny` 为网关用同一次 `computeCostCny` 累加的非负有限浮点（未舍入），`unpricedRequests` 为当日无法完整计价但有 tokens 的记录数（无配置价格，或只有 `total_tokens` 缺少 prompt/completion 拆分）；`(date, accountId)` 唯一，数组按 `date`、`accountId` 字典序排序。`models[]` 为该日按已知消费金额降序、同额按模型名升序的 top-12 实际计费模型 `{ model, costCny, unpricedRequests, tokens }`（只给消费金额与总 Tokens；cache 已含在记录总量内，不重复相加；`Σ models ≤ 行合计`，差额即插件「其他」）。`endDate` 与 `gridEndDate` 之间是未来日期，只用于保持网格形状，不作为“已确认零用量”。字段存在但结构非法（含 `costSupported: true` 却缺/非法消费金额字段）时插件按“数据异常”处理，不渲染任何用量；`usageHeatmap` 缺失（旧网关）时显示“当前网关未提供年度用量”。旧网关仍可返回不含 `costSupported`/消费金额字段的合法 `usageHeatmap`，此时插件只省略该行、不显示伪造 `¥0.00`，原有汇总/账号管理/校准不受影响。插件不会为热力图新增请求。
- `usageSpending` 为消费金额柱状图数据（契约见仓库 `docs/contracts/usage-spending-chart.md`）：`{ timeZone: 'Asia/Shanghai', endDate, currentHour, startDate, modelBreakdownSupported, modelTokenBreakdownSupported, futureTruncated, days[], hours[] }`；`startDate = endDate - 29 天`，`days[]` 为窗口内有记录的 `{ date, accountId, tokens, requests, costCny, unpricedRequests, models[], modelOverflow }`（按 date/accountId 排序、唯一），`hours[]` 仅今日 `hour <= currentHour` 的有记录小时桶（按 hour/accountId 排序、唯一）。`costCny` 为非负有限浮点（未舍入），`unpricedRequests` 为桶内无法完整计价但有 tokens 的记录数（无配置价格，或只有 `total_tokens`、缺少 prompt/completion 拆分；Tokens 仍保留，不伪造完整 ¥0.00）。`models[]` 按已知消费降序/同额模型名升序，每项 `{ model, costCny, unpricedRequests, tokens }`（`tokens` 为总 Tokens，仅在 `modelTokenBreakdownSupported: true` 时出现；cache 已包含在记录总量中，不重复相加，v4 已删除输入/输出/缓存分解），每桶按已知消费金额保留最多 12 项（高消费金额者优先，低者落 overflow）；超限或无可读模型名的记录聚合到 `modelOverflow = { costCny, unpricedRequests, records }`，金额仍计入桶总额，其余 Token 由客户端按桶总量减前 5 模型得到。模型名来自实际计费模型，保留消费金额与未计价语义；模型明细仅用于展示，客户端不重新估价。小时桶保留昨日、今日与未来 7 天记录，未来日期成为今日/昨日后小时/模型完整；超过窗口时 `futureTruncated: true` 并在插件内显示不完整提示。今日日行由可见小时重聚，未来小时不返回。字段存在但非法按“数据异常”处理；`usageSpending` 缺失（旧网关）时仅消费金额面板提示不支持；模型明细缺失（中间版本）时降级为单色并禁用「按模型」，模型金额存在但缺 Token 能力时只隐藏逐模型 Token 并显示说明；两卡/热力图/管理不受影响。插件不会为图表新增请求。
- `viewPreferences` 为可选的视图偏好文档（契约见仓库 `docs/contracts/view-preferences.md`）：`{ version: 1, view: { spendingRange: 'today'|'7d'|'30d', spendingByModel: boolean, spendingAccountId: null|账号slug, heatmapAccountId: null|账号slug, spendingMetric: 'cost'|'tokens' } }`，`null` 表示全部账号；`spendingMetric` 是消费柱状图的度量（`cost` 消费金额 / `tokens` Tokens 用量，默认 `cost`），可缺省——旧的四字段文档读为 `cost` 且回显恒为五字段，因此升级后首次写回即开始持久化度量。字段随快照一起返回，插件在第一帧就恢复已保存的范围/按模型/度量/两个账号筛选，不会先渲染默认值再闪回。字段缺失（旧网关）时视为不支持：插件保持默认且**不发起任何偏好写请求**；网关回显无 `spendingMetric` 键时插件省略该字段写回（其余四项照常保存），度量只在本次页面会话内生效。字段存在但文档损坏/版本不符/含越界字段时，插件同样回退默认值、页面与账号操作不受影响，并在用户下次修改时写回合法文档。保存的账号 id 若已不在当前 `accounts` 中，仅该图表回退“全部账号”；归档但仍存在的账号照常恢复。
- 并发与 tokens 是非负安全整数；累计 tokens 不得小于今日，cache tokens 包含在 input 内且不得超过对应 input。`usage` 同一账号同一模型最多一行。
- 模型价格单位为 **人民币元 / 一百万 tokens**。`cachedInputCnyPerMillion` 可选，缺省回退普通输入价；`offPeak` 可选，窗口内三个价格整体替换基础价格。价格缺失时仍显示 tokens，但对应账号和总计的余额估算不可用。
- **余额估算优先使用网关的 `totalCostCny`**（按每条台账记录的时间戳分别应用忙/闲时价与缓存折价）；旧网关缺该字段时才回退 `modelPrices` + 聚合 tokens 计算。`totalCostCny: null` 表示存在无法定价的用量，不给出余额。
- 校准余额只保存在当前浏览器插件的 `localStorage` 中。用户在估算数字原位输入平台余额，保存动作的当下作为校准时间；请求在内部附带该时间，网关返回校准时刻累计费用基准：`估算余额 = 校准余额 - (当前累计消耗 - 校准时累计消耗)`。
- 每个账号只显示一个“估算余额”数字，不显示“已保存的平台校准值”卡片、规则说明或数据时间戳。保存/清除校准以及其它操作的结果由页面内 toast 显示，toast 不会被紧接着的快速刷新清除，而是在完整显示 2000ms 后淡出移除。

### 管理写接口

所有写请求都是 JSON、`credentials: "omit"`、带 `X-KeyPool-Admin: 1` 与 `Accept: application/json`；页面不使用旧的 `/admin/keys/:name/enable|disable`。

```text
POST  /api/admin/accounts              { "name": "...", "key": "<your-api-key>" }
PATCH /api/admin/accounts/:id          { "enabled": false }
PUT   /api/admin/accounts/order        { "ids": ["...", "..."] }
POST  /api/admin/accounts/:id/restore  {}
POST  /api/admin/accounts/:id/archive  {}
PUT   /api/admin/view-preferences      { "version": 1, "view": { ... } }   # 视图偏好（4 KiB 上限）
GET   /api/admin/view-preferences                                          # 人工核对用
```

队列排序 `ids` 必须恰好包含当前可用队列（`enabled && !archived`）每个账号一次；已归档排序走 `PUT /api/admin/accounts/archived-order`，`ids` 必须恰好包含当前已归档分区（`!enabled || archived`）每个账号一次。插件在拖动/键盘排序后提交对应分区的完整顺序，两个分区互不破坏。手动归档只接受空对象 `{}`，成功后账号以 `exhausted` 原因进入已归档视图末尾（可恢复；删除是另一项需确认的操作）；失败时账号保留在可用队列。停用 `PATCH {"enabled":false}` 会把账号移到已归档末尾（`archived` 仍为 false），启用会回到可用队列末尾。视图偏好 `view` 只接受五个白名单字段（范围枚举、布尔、可空账号 slug、度量枚举且可缺省为 `cost`），多余字段/未知版本/越界值返回 400 `INVALID_VIEW_PREFERENCES`，写盘失败返回 500 `VIEW_PREFERENCES_WRITE_FAILED`；文档原子写入网关配置文件同目录的 `view-preferences.json`，不写 `keys.json`，日志不记录偏好内容。错误用 `{ "error": { "message", "type", "code" } }`，页面按 `code` 显示可读反馈，绝不回显完整 key。

## 构建与检查

无需安装依赖：

```sh
node scripts/build.mjs
node scripts/test.mjs
node --check src/client.js
node --check client.js
```

`client.js` 是生成的完整运行时入口；`src/client.js` 和 `src/core.js` 是源文件。包内没有指向外部目录的链接，也不需要安装第三方运行时依赖。