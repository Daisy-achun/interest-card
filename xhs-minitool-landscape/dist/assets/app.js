(function () {
  'use strict';

  var SCENES = [
    {
      id: 'snow', name: '雪地', grain: 1729, textLimit: 21,
      hint: '在松软的雪上写几个字', titleHint: '把字写进雪里',
      looks: [
        { id: 'snow-velvet', name: '绒雪', src: './assets/images/snow-velvet.jpg', velvet: true, snowLine: 0.32 },
        { id: 'snow-wallpaper', name: '雪林', src: './assets/images/snow-wallpaper.jpg', snowLine: 0.3 },
        { id: 'snow-moon', name: '暮雪木屋', src: './assets/images/snow-moon.jpg', snowLine: 0.28 },
        { id: 'snow-yard', name: '晴日庭院', src: './assets/images/snow-yard.jpg', snowLine: 0.25 },
        { id: 'snow-hill', name: '落日雪坡', src: './assets/images/snow-hill.jpg', snowLine: 0.29 },
        { id: 'snow-morning', name: '树影雪地', src: './assets/images/snow-morning.jpg', snowLine: 0.23 }
      ]
    },
    {
      id: 'sand', name: '沙滩', grain: 3083, textLimit: 48,
      hint: '在潮湿的沙上划一道痕', titleHint: '把字写在沙上',
      looks: [
        { id: 'sand-wallpaper', name: '金沙', src: './assets/images/sand-wallpaper.jpg', snowLine: 0.42 },
        { id: 'sand-pink', name: '粉贝晨潮', src: './assets/images/sand-pink.jpg', snowLine: 0.4 },
        { id: 'sand-fire', name: '傍晚烟火', src: './assets/images/sand-fire.jpg', snowLine: 0.44 },
        { id: 'sand-sunset', name: '海边日落', src: './assets/images/sand-sunset.jpg', snowLine: 0.42 },
        { id: 'sand-gold-tide', name: '金色落潮', src: './assets/images/sand-gold-tide.jpg', snowLine: 0.5 },
        { id: 'sand-rose', name: '晴日玫瑰', src: './assets/images/sand-rose.jpg', snowLine: 0.36 }
      ]
    },
    {
      id: 'rain', name: '雨天车窗', grain: 9151, textLimit: 21,
      hint: '擦开车窗水雾，画只小猫', titleHint: '把字写在车窗上',
      looks: [
        { id: 'rain-wallpaper', name: '雨夜街灯', src: './assets/images/rain-wallpaper.jpg' },
        { id: 'rain-neon', name: '霓虹小巷', src: './assets/images/rain-neon.jpg' },
        { id: 'rain-amber', name: '雨中咖啡馆', src: './assets/images/rain-amber.jpg' }
      ]
    }
  ];

  var TIPS = [
    { id: 'fine', label: '细枝', size: 0.56 },
    { id: 'finger', label: '指尖', size: 1 },
    { id: 'wide', label: '宽笔', size: 1.48 }
  ];

  var FONTS = [
    { id: 'natural', name: '自然手写', sample: null },
    { id: 'soft', name: '圆润手写', sample: './assets/images/fonts/soft.png' },
    { id: 'ink', name: '细笔行楷', sample: './assets/images/fonts/ink.png' },
    { id: 'casual', name: '随性手记', sample: './assets/images/fonts/casual.png' }
  ];

  var MATERIAL_NAMES = {
    heart: '爱心', bow: '蝴蝶结', spark: '闪闪', star: '星星', flake: '雪花', flower: '小花',
    cloud: '云朵', snowman: '雪人', bear: '小熊', rabbit: '兔兔', cat: '猫猫', paw: '爪印',
    steps: '脚印', letter: '信封', crab: '螃蟹', shell: '贝壳', starfish: '海星', wave: '浪花',
    sail: '帆船', umbrella: '雨伞', drops: '雨滴', mug: '热茶', moon: '弯月', window: '窗灯'
  };

  var SCENE_MATERIALS = {
    snow: ['heart', 'flake', 'snowman', 'bear', 'rabbit', 'cat', 'paw', 'steps', 'spark', 'star', 'letter', 'bow'],
    sand: ['crab', 'shell', 'starfish', 'wave', 'sail', 'heart', 'flower', 'spark', 'letter'],
    rain: ['umbrella', 'drops', 'mug', 'moon', 'window', 'cloud', 'cat', 'heart', 'letter', 'spark']
  };

  var TEXT_ACTION = { snow: '写到雪地上', sand: '写到沙滩上', rain: '写到车窗上' };
  var TEXT_PLACEHOLDER = { snow: '比如：今日好雪', sand: '比如：今日看海', rain: '比如：听雨' };
  var SENSITIVE_INPUT_HINT = '含敏感内容，请修改后再写';
  var LOCAL_BLOCK = /来酒店|酒店见|宾馆见|加微信|加vx|加qq|约炮|一夜情|裸聊|赌博|毒品|冰毒|海洛因/i;
  var WORKS_KEY = 'xhs_landscape_works_v1';

  var studio = document.getElementById('studio');
  var boot = document.getElementById('boot');
  var canvas = document.getElementById('board');
  var ctx = canvas.getContext('2d');
  var hint = document.getElementById('hint');
  var hintMain = document.getElementById('hintMain');
  var hintSub = document.getElementById('hintSub');
  var hintAction = document.getElementById('hintAction');
  var feedback = document.getElementById('feedback');
  var lookBar = document.getElementById('lookBar');
  var toolbar = document.getElementById('toolbar');
  var tipPanel = document.getElementById('tipPanel');
  var materialPanel = document.getElementById('materialPanel');
  var textModal = document.getElementById('textModal');
  var textInput = document.getElementById('textInput');
  var textError = document.getElementById('textError');
  var textCount = document.getElementById('textCount');
  var textTitle = document.getElementById('textTitle');
  var fontRow = document.getElementById('fontRow');
  var btnConfirmText = document.getElementById('btnConfirmText');
  var fineTwig = document.getElementById('fineTwig');
  var worksSheet = document.getElementById('worksSheet');
  var worksList = document.getElementById('worksList');

  var photoCache = {};
  var selected = 'snow';
  var lookPrefs = { snow: 'snow-velvet', sand: 'sand-wallpaper', rain: 'rain-wallpaper' };
  var tip = 'fine';
  var tool = 'pen';
  var fontStyle = 'natural';
  var stack = { snow: [], sand: [], rain: [] };
  var gesture = null;
  var drawing = false;
  var holdTimer = 0;
  var terrainRenderer = null;
  var rainRenderer = null;
  var photo = null;
  var cssW = 0;
  var cssH = 0;
  var dpr = 1;
  var tipsOpen = false;
  var materialsOpen = false;
  var looksOpen = false;
  var pendingStamp = null;
  var saving = false;
  var twigActive = false;
  var feedbackTimer = 0;
  var writingText = false;
  var textFrame = 0;
  var lastActionAt = 0;

  function scene() {
    for (var i = 0; i < SCENES.length; i++) if (SCENES[i].id === selected) return SCENES[i];
    return SCENES[0];
  }

  function look() {
    var sc = scene();
    var id = lookPrefs[sc.id];
    for (var i = 0; i < sc.looks.length; i++) if (sc.looks[i].id === id) return sc.looks[i];
    return sc.looks[0];
  }

  function strokes() { return stack[selected] || []; }

  function setFeedback(text) {
    feedback.textContent = text || '';
    if (feedbackTimer) clearTimeout(feedbackTimer);
    if (text) {
      feedbackTimer = setTimeout(function () {
        if (feedback.textContent === text) feedback.textContent = '';
      }, 2200);
    }
  }

  function tipMeta() {
    for (var i = 0; i < TIPS.length; i++) if (TIPS[i].id === tip) return TIPS[i];
    return TIPS[0];
  }

  function tipLabel(id) {
    if (selected === 'rain' && id === 'fine') return '细笔';
    for (var i = 0; i < TIPS.length; i++) if (TIPS[i].id === id) return TIPS[i].label;
    return '细枝';
  }

  function textLimit() { return scene().textLimit || 21; }

  function charCount(value) {
    return Array.from(String(value || '').replace(/\n/g, '')).length;
  }

  function isBlocked(text) {
    return LOCAL_BLOCK.test(String(text || '').replace(/\s+/g, ''));
  }

  function moveTwig(point) {
    if (!fineTwig) return;
    if (!point) {
      fineTwig.style.opacity = '0';
      return;
    }
    fineTwig.style.opacity = '1';
    fineTwig.style.transform = 'translate(' + (point.x * cssW - 1) + 'px, ' + (point.y * cssH) + 'px) rotate(38deg)';
  }

  function syncTwigVisibility() {
    if (!(tip === 'fine' && selected !== 'rain')) {
      twigActive = false;
      moveTwig(null);
      if (fineTwig) fineTwig.style.display = 'none';
      return;
    }
    if (fineTwig) fineTwig.style.display = 'block';
  }

  function loadImage(src) {
    if (photoCache[src]) return photoCache[src];
    photoCache[src] = new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
    return photoCache[src];
  }

  function drawBackdrop(target, image, width, height) {
    var scale = Math.max(width / image.width, height / image.height);
    var dw = image.width * scale;
    var dh = image.height * scale;
    target.drawImage(image, (width - dw) / 2, (height - dh) / 2, dw, dh);
  }

  function rebuildRenderer() {
    if (!cssW || !cssH || !photo) return;
    terrainRenderer = null;
    rainRenderer = null;
    if (selected === 'rain') {
      rainRenderer = window.LandscapeRain.createRainRenderer(cssW, cssH, scene().grain, photo);
    } else {
      var off = document.createElement('canvas');
      off.width = Math.ceil(cssW);
      off.height = Math.ceil(cssH);
      var octx = off.getContext('2d');
      drawBackdrop(octx, photo, cssW, cssH);
      var lk = look();
      var velvet = !!lk.velvet;
      var foreground = cssH * (lk.snowLine != null ? lk.snowLine : (selected === 'sand' ? 0.42 : 0.32));
      terrainRenderer = window.LandscapeTerrain.createTerrainRenderer(
        cssW,
        cssH,
        scene().grain,
        off,
        foreground,
        selected === 'sand' ? 'sand' : 'snow',
        velvet,
        selected === 'sand' || velvet ? 1 : -1
      );
    }
    paint();
  }

  function paint() {
    if (!cssW || !cssH) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    var all = strokes().slice();
    if (gesture) all.push(gesture);
    if (selected === 'rain' && rainRenderer) {
      rainRenderer(all, ctx);
    } else if (terrainRenderer) {
      if (photo) drawBackdrop(ctx, photo, cssW, cssH);
      if (all.length) terrainRenderer(all, ctx);
    } else if (photo) {
      drawBackdrop(ctx, photo, cssW, cssH);
    }
    hint.classList.toggle('hidden', all.length > 0 || !!pendingStamp);
  }

  function resize() {
    var rect = document.getElementById('stage').getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = Math.max(280, Math.floor(rect.width));
    cssH = Math.max(420, Math.floor(rect.height));
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    rebuildRenderer();
  }

  function pointerPos(evt) {
    var rect = canvas.getBoundingClientRect();
    var touch = (evt.touches && evt.touches[0]) || (evt.changedTouches && evt.changedTouches[0]);
    var clientX = touch ? touch.clientX : evt.clientX;
    var clientY = touch ? touch.clientY : evt.clientY;
    return {
      x: (clientX - rect.left) / Math.max(1, rect.width),
      y: (clientY - rect.top) / Math.max(1, rect.height),
      time: Date.now(),
      pressure: (evt.pressure != null && evt.pressure > 0) ? evt.pressure : 0.45
    };
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function stopTextAnimation() {
    if (textFrame) {
      cancelAnimationFrame(textFrame);
      textFrame = 0;
    }
    writingText = false;
  }

  function animateTextStroke(inscription, steps) {
    if (prefersReducedMotion()) {
      delete inscription.progress;
      paint();
      syncPanels();
      return;
    }
    writingText = true;
    syncPanels();
    inscription.progress = 0;
    paint();
    var duration = Math.min(11000, 360 + steps * 108);
    var start = Date.now();
    function tick() {
      var fraction = Math.min(1, (Date.now() - start) / duration);
      if (fraction >= 1) {
        delete inscription.progress;
        writingText = false;
        textFrame = 0;
        paint();
        syncPanels();
        return;
      }
      inscription.progress = fraction * (steps + 0.2);
      paint();
      textFrame = requestAnimationFrame(tick);
    }
    textFrame = requestAnimationFrame(tick);
  }

  function endGesture(evt) {
    if (!drawing) return;
    if (evt) evt.preventDefault();
    drawing = false;
    if (!gesture) return;
    gesture.hold = Date.now() - holdTimer;
    if (gesture.points.length > 1 || selected === 'rain') {
      stack[selected] = strokes().concat([gesture]);
    }
    gesture = null;
    twigActive = false;
    moveTwig(null);
    paint();
    syncPanels();
  }

  function onDown(evt) {
    if (saving || writingText) return;
    evt.preventDefault();
    // 仅在面板开着时收起，避免每次落笔都重建工具栏导致按钮点不中
    if (looksOpen || tipsOpen || materialsOpen) {
      looksOpen = false;
      tipsOpen = false;
      materialsOpen = false;
      renderLooks();
      syncPanels();
    }
    var p = pointerPos(evt);
    if (pendingStamp) {
      stack[selected] = strokes().concat([{ tool: 'stamp', kind: pendingStamp, x: p.x, y: p.y }]);
      pendingStamp = null;
      materialsOpen = false;
      syncPanels();
      paint();
      setFeedback('素材已落在风景里');
      return;
    }
    if (tool !== 'pen' && tool !== 'eraser') return;
    drawing = true;
    holdTimer = Date.now();
    gesture = { tool: tool, size: tipMeta().size, points: [p], hold: 0 };
    twigActive = tool === 'pen' && tip === 'fine' && selected !== 'rain';
    if (twigActive) moveTwig(p);
    paint();
  }

  function onMove(evt) {
    if (!drawing || !gesture) return;
    evt.preventDefault();
    var next = pointerPos(evt);
    gesture.points.push(next);
    gesture.hold = Date.now() - holdTimer;
    if (twigActive) moveTwig(next);
    paint();
  }

  function onUp(evt) {
    endGesture(evt);
  }

  function syncChrome() {
    studio.className = 'studio theme-' + selected;
    var sc = scene();
    hintMain.textContent = selected === 'snow' ? '把字写进雪里' : sc.hint;
    hintSub.textContent = '按住并滑动';
    textTitle.textContent = sc.titleHint;
    textInput.placeholder = TEXT_PLACEHOLDER[selected] || '';
    btnConfirmText.textContent = TEXT_ACTION[selected] || '写下';
    syncTwigVisibility();
    updateTextChrome();
  }

  function updateTextChrome() {
    var n = charCount(textInput.value);
    var limit = textLimit();
    textCount.textContent = n + ' / ' + limit;
    textCount.classList.toggle('is-over', n > limit);
    var disabled = !n || n > limit || !!textError.textContent;
    btnConfirmText.classList.toggle('is-disabled', disabled);
  }

  function renderLooks() {
    lookBar.innerHTML = '';
    var looks = scene().looks;
    var current = look();
    var showInline = !looksOpen;
    if (showInline) {
      looks.slice(0, 3).forEach(function (item) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'look-chip' + (item.id === current.id ? ' is-on' : '');
        btn.textContent = item.name;
        btn.addEventListener('click', function () {
          lookPrefs[selected] = item.id;
          looksOpen = false;
          switchLook();
        });
        lookBar.appendChild(btn);
      });
    }
    if (looks.length > 3) {
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'look-chip looks-more-btn';
      var hidden = looks.slice(0, 3).every(function (item) { return item.id !== current.id; });
      more.textContent = looksOpen ? '收起 ▴' : (hidden ? current.name : '更多 ▾');
      more.addEventListener('click', function () {
        looksOpen = !looksOpen;
        renderLooks();
      });
      lookBar.appendChild(more);
    }
    if (looksOpen) {
      var drop = document.createElement('div');
      drop.className = 'looks-dropdown';
      looks.forEach(function (item) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'look-chip' + (item.id === current.id ? ' is-on' : '');
        btn.textContent = item.name;
        btn.addEventListener('click', function () {
          lookPrefs[selected] = item.id;
          looksOpen = false;
          switchLook();
        });
        drop.appendChild(btn);
      });
      lookBar.appendChild(drop);
    }
  }

  function renderToolbar() {
    toolbar.innerHTML = '';
    var scenesRow = document.createElement('div');
    scenesRow.className = 'toolbar-scenes';
    SCENES.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.name;
      if (item.id === selected) btn.className = 'is-on';
      function switchScene(evt) {
        if (evt) { evt.preventDefault(); evt.stopPropagation(); }
        if (writingText || btn.disabled) return;
        endGesture();
        selected = item.id;
        tipsOpen = false;
        materialsOpen = false;
        looksOpen = false;
        pendingStamp = null;
        twigActive = false;
        moveTwig(null);
        setFeedback('');
        syncChrome();
        renderLooks();
        syncPanels();
        switchLook(true);
      }
      btn.addEventListener('click', switchScene);
      btn.addEventListener('touchend', switchScene, { passive: false });
      if (writingText) {
        btn.classList.add('is-disabled');
        btn.disabled = true;
      }
      scenesRow.appendChild(btn);
    });
    var historyBtn = document.createElement('button');
    historyBtn.type = 'button';
    historyBtn.className = 'works-entry';
    historyBtn.textContent = '制作历史';
    function openHistoryTap(evt) {
      if (evt) { evt.preventDefault(); evt.stopPropagation(); }
      endGesture();
      openHistory();
    }
    historyBtn.addEventListener('click', openHistoryTap);
    historyBtn.addEventListener('touchend', openHistoryTap, { passive: false });
    scenesRow.appendChild(historyBtn);
    toolbar.appendChild(scenesRow);

    var toolsRow = document.createElement('div');
    toolsRow.className = 'toolbar-tools';
    var actions = [
      { id: 'type', label: '打字' },
      { id: 'materials', label: '素材' },
      { id: 'pen', label: '笔' },
      { id: 'eraser', label: '橡皮' },
      { id: 'undo', label: '撤销' },
      { id: 'reset', label: '重写' },
      { id: 'save', label: saving ? '生成中' : '保存', cls: 'save' }
    ];
    actions.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      if (item.cls) btn.className = item.cls;
      if ((item.id === 'pen' || item.id === 'eraser') && tool === item.id) btn.classList.add('is-on');
      if (item.id === 'materials' && (materialsOpen || pendingStamp)) btn.classList.add('is-on');
      if ((item.id === 'undo' || item.id === 'reset' || item.id === 'save') && (!strokes().length || writingText)) {
        btn.classList.add('is-disabled');
        btn.disabled = true;
      }
      if ((item.id === 'type' || item.id === 'materials' || item.id === 'pen' || item.id === 'eraser') && writingText) {
        btn.classList.add('is-disabled');
        btn.disabled = true;
      }
      if (item.id === 'save' && saving) {
        btn.classList.add('is-disabled');
        btn.disabled = true;
      }
      // 用 touchend + click 双绑定，避免书写后第一次点击被吞
      function fire(evt) {
        if (evt) {
          evt.preventDefault();
          evt.stopPropagation();
        }
        endGesture();
        handleAction(item.id);
      }
      btn.addEventListener('click', fire);
      btn.addEventListener('touchend', function (evt) {
        if (btn.disabled) return;
        fire(evt);
      }, { passive: false });
      toolsRow.appendChild(btn);
    });
    toolbar.appendChild(toolsRow);
  }

  function renderTips() {
    tipPanel.innerHTML = '';
    TIPS.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      if (item.id === tip) btn.className = 'is-on';
      var sample = document.createElement('span');
      sample.className = 'tip-sample';
      sample.style.height = Math.round(item.size * 5) + 'px';
      var label = document.createElement('span');
      label.textContent = tipLabel(item.id);
      btn.appendChild(sample);
      btn.appendChild(label);
      btn.addEventListener('click', function () {
        tip = item.id;
        tipsOpen = false;
        syncChrome();
        syncPanels();
      });
      tipPanel.appendChild(btn);
    });
  }

  function renderMaterials() {
    materialPanel.innerHTML = '';
    var heading = document.createElement('div');
    heading.className = 'material-heading';
    heading.innerHTML = '<span class="material-title">素材</span>';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'material-close';
    close.setAttribute('aria-label', '关闭素材');
    close.textContent = '×';
    close.addEventListener('click', function () {
      materialsOpen = false;
      pendingStamp = null;
      syncPanels();
    });
    heading.appendChild(close);
    materialPanel.appendChild(heading);

    var grid = document.createElement('div');
    grid.className = 'material-grid';
    var ids = SCENE_MATERIALS[selected] || [];
    ids.forEach(function (id) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'material-btn';
      var img = document.createElement('img');
      img.className = 'material-icon';
      img.alt = '';
      img.src = './assets/images/materials/' + id + '.png';
      var name = document.createElement('span');
      name.className = 'material-name';
      name.textContent = MATERIAL_NAMES[id] || id;
      btn.appendChild(img);
      btn.appendChild(name);
      btn.addEventListener('click', function () {
        pendingStamp = id;
        materialsOpen = false;
        syncPanels();
        setFeedback('点画面放置');
      });
      grid.appendChild(btn);
    });
    materialPanel.appendChild(grid);
  }

  function renderFonts() {
    fontRow.innerHTML = '';
    FONTS.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'font-btn' + (item.id === fontStyle ? ' is-on' : '');
      if (item.sample) {
        var img = document.createElement('img');
        img.className = 'font-btn-sample-image';
        img.src = item.sample;
        img.alt = '';
        btn.appendChild(img);
      } else {
        var sample = document.createElement('span');
        sample.className = 'font-btn-sample';
        sample.textContent = '写';
        btn.appendChild(sample);
      }
      var name = document.createElement('span');
      name.className = 'font-btn-name';
      name.textContent = item.name;
      btn.appendChild(name);
      btn.addEventListener('click', function () {
        fontStyle = item.id;
        renderFonts();
      });
      fontRow.appendChild(btn);
    });
  }

  function syncPanels() {
    tipPanel.classList.toggle('hidden', !tipsOpen);
    materialPanel.classList.toggle('hidden', !materialsOpen);
    renderToolbar();
    renderTips();
    if (materialsOpen) renderMaterials();
  }

  function openText() {
    if (writingText) return;
    tipsOpen = false;
    materialsOpen = false;
    looksOpen = false;
    pendingStamp = null;
    syncPanels();
    renderLooks();
    var previous = null;
    var list = strokes();
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].tool === 'text') { previous = list[i]; break; }
    }
    textError.textContent = '';
    textInput.value = previous ? previous.text : '';
    fontStyle = previous && previous.style ? previous.style : 'natural';
    renderFonts();
    syncChrome();
    textModal.classList.remove('hidden');
    textModal.setAttribute('aria-hidden', 'false');
    setTimeout(function () { textInput.focus(); }, 30);
  }

  function closeText() {
    textModal.classList.add('hidden');
    textModal.setAttribute('aria-hidden', 'true');
  }

  function handleAction(id) {
    var now = Date.now();
    if (now - lastActionAt < 280) return;
    lastActionAt = now;
    if (writingText) return;
    if (id === 'type') {
      openText();
      return;
    }
    if (id === 'materials') {
      materialsOpen = !materialsOpen;
      tipsOpen = false;
      looksOpen = false;
      pendingStamp = null;
      setFeedback('');
      syncPanels();
      renderLooks();
      return;
    }
    if (id === 'pen') {
      materialsOpen = false;
      looksOpen = false;
      pendingStamp = null;
      setFeedback('');
      if (tool === 'pen') tipsOpen = !tipsOpen;
      else {
        tool = 'pen';
        tipsOpen = false;
      }
      syncPanels();
      renderLooks();
      return;
    }
    if (id === 'eraser') {
      tool = 'eraser';
      tipsOpen = false;
      materialsOpen = false;
      looksOpen = false;
      pendingStamp = null;
      setFeedback('');
      syncPanels();
      renderLooks();
      return;
    }
    if (id === 'undo') {
      if (!strokes().length) return;
      stopTextAnimation();
      stack[selected] = strokes().slice(0, -1);
      paint();
      syncPanels();
      return;
    }
    if (id === 'reset') {
      if (!strokes().length) return;
      stopTextAnimation();
      stack[selected] = [];
      paint();
      syncPanels();
      return;
    }
    if (id === 'save') saveWork();
  }

  function switchLook(silent) {
    syncChrome();
    renderLooks();
    loadImage(look().src).then(function (img) {
      photo = img;
      rebuildRenderer();
      if (!silent) setFeedback('已切换到' + look().name);
    });
  }

  function readWorks() {
    try {
      var raw = localStorage.getItem(WORKS_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function writeWorks(list) {
    try {
      localStorage.setItem(WORKS_KEY, JSON.stringify(list.slice(0, 12)));
    } catch (e) { /* ignore quota */ }
  }

  function openHistory() {
    worksSheet.classList.remove('hidden');
    worksSheet.setAttribute('aria-hidden', 'false');
    renderWorks();
  }

  function closeHistory() {
    worksSheet.classList.add('hidden');
    worksSheet.setAttribute('aria-hidden', 'true');
  }

  function renderWorks() {
    var list = readWorks();
    worksList.innerHTML = '';
    if (!list.length) {
      var empty = document.createElement('p');
      empty.className = 'works-status';
      empty.textContent = '保存的作品会出现在这里';
      worksList.appendChild(empty);
      return;
    }
    var grid = document.createElement('div');
    grid.className = 'works-grid';
    list.forEach(function (work) {
      var tile = document.createElement('div');
      tile.className = 'work-tile';
      var img = document.createElement('img');
      img.className = 'work-thumb';
      img.src = work.thumb || work.dataUrl;
      img.alt = '作品';
      var meta = document.createElement('div');
      meta.className = 'work-meta';
      meta.innerHTML = '<div class="work-name">' + (work.name || '风景作品') + '</div><div class="work-date">' + (work.date || '') + '</div>';
      var actions = document.createElement('div');
      actions.className = 'work-actions';
      var preview = document.createElement('button');
      preview.type = 'button';
      preview.textContent = '查看';
      preview.addEventListener('click', function () { showPreview(work.dataUrl || work.thumb); });
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger';
      del.textContent = '删除';
      del.addEventListener('click', function () {
        writeWorks(readWorks().filter(function (item) { return item.id !== work.id; }));
        renderWorks();
      });
      actions.appendChild(preview);
      actions.appendChild(del);
      tile.appendChild(img);
      tile.appendChild(meta);
      tile.appendChild(actions);
      grid.appendChild(tile);
    });
    worksList.appendChild(grid);
  }

  function getMiniTool() {
    return window.xhs && window.xhs.miniTool ? window.xhs.miniTool : null;
  }

  function saveWork() {
    if (saving || !strokes().length) return;
    saving = true;
    syncPanels();
    setFeedback('正在保存…');
    var dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    var thumb = canvas.toDataURL('image/jpeg', 0.55);
    var now = new Date();
    var work = {
      id: String(Date.now()),
      name: look().name + ' · ' + scene().name,
      date: now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate(),
      dataUrl: dataUrl,
      thumb: thumb
    };
    writeWorks([work].concat(readWorks()));

    var miniTool = getMiniTool();
    function done(msg) {
      saving = false;
      syncPanels();
      setFeedback(msg);
    }
    if (miniTool && typeof miniTool.saveImageToPhotosAlbum === 'function') {
      var task = typeof miniTool.writeTempFile === 'function'
        ? miniTool.writeTempFile({ data: dataUrl }).then(function (res) {
          return miniTool.saveImageToPhotosAlbum({ filePath: res.filePath });
        })
        : miniTool.saveImageToPhotosAlbum({ filePath: dataUrl });
      task.then(function () { done('已保存到相册与制作历史'); })
        .catch(function () {
          done('已存入制作历史，可长按预览图保存');
          showPreview(dataUrl);
        });
      return;
    }
    done('已存入制作历史');
    showPreview(dataUrl);
  }

  function showPreview(dataUrl) {
    var old = document.getElementById('previewSheet');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var sheet = document.createElement('div');
    sheet.id = 'previewSheet';
    sheet.className = 'works-backdrop';
    sheet.innerHTML = '<div class="works-sheet"><div class="works-heading"><h2 class="works-title">作品预览</h2><button type="button" class="works-close" id="closePreview">关闭</button></div><img class="work-thumb" alt="作品预览" style="height:auto;max-height:70vh;border-radius:10px;" /><p class="works-status">可长按图片保存或截屏收藏</p></div>';
    sheet.querySelector('img').src = dataUrl;
    document.body.appendChild(sheet);
    sheet.querySelector('#closePreview').addEventListener('click', function () {
      if (sheet.parentNode) sheet.parentNode.removeChild(sheet);
    });
  }

  function bindTextModal() {
    document.getElementById('btnCancelText').addEventListener('click', closeText);
    textInput.addEventListener('input', function () {
      if (textInput.value.length > 120) textInput.value = textInput.value.slice(0, 120);
      if (textInput.value.trim() && isBlocked(textInput.value)) {
        textError.textContent = SENSITIVE_INPUT_HINT;
      } else {
        textError.textContent = '';
      }
      updateTextChrome();
    });
    btnConfirmText.addEventListener('click', function () {
      if (btnConfirmText.classList.contains('is-disabled') || writingText) return;
      var raw = (textInput.value || '').trim();
      var n = charCount(raw);
      var limit = textLimit();
      if (!raw || !n) return;
      if (n > limit) {
        textError.textContent = '请输入符合字数要求的文字';
        updateTextChrome();
        return;
      }
      if (isBlocked(raw)) {
        textError.textContent = SENSITIVE_INPUT_HINT;
        updateTextChrome();
        return;
      }
      var previous = null;
      var list = strokes();
      for (var i = list.length - 1; i >= 0; i--) {
        if (list[i].tool === 'text') { previous = list[i]; break; }
      }
      closeText();
      if (previous && previous.text === raw && previous.style === fontStyle) {
        paint();
        return;
      }
      stopTextAnimation();
      var lk = look();
      // 清空地形文字缓存，确保使用最新笔顺雕刻
      if (terrainRenderer && terrainRenderer.clearLettering) terrainRenderer.clearLettering();
      if (rainRenderer && rainRenderer.clearLettering) rainRenderer.clearLettering();
      var ink = window.LandscapeTextInk.createTextInk(raw, fontStyle, cssW || 360, cssH || 640, {
        sand: selected === 'sand',
        velvet: !!(lk && lk.velvet),
        rain: selected === 'rain',
        foregroundLine: (cssH || 640) * ((lk && lk.snowLine) != null ? lk.snowLine : (selected === 'sand' ? 0.42 : 0.32))
      });
      var inscription = { tool: 'text', text: raw, style: fontStyle, progress: 0 };
      stack[selected] = list.concat([inscription]);
      setFeedback(TEXT_ACTION[selected] || '短句已写入风景');
      animateTextStroke(inscription, ink.steps || Math.max(1, n));
    });
  }

  function bindPointer() {
    canvas.addEventListener('mousedown', onDown);
    canvas.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    canvas.addEventListener('touchstart', onDown, { passive: false });
    canvas.addEventListener('touchmove', onMove, { passive: false });
    // 手指在工具栏上松开时也要结束书写，避免下一次要点画布才能点按钮
    window.addEventListener('touchend', onUp, { passive: false });
    window.addEventListener('touchcancel', onUp, { passive: false });
    window.addEventListener('resize', resize);
    hintAction.addEventListener('click', openText);
    document.getElementById('btnCloseWorks').addEventListener('click', closeHistory);
    // 工具栏直接吃掉触摸，不让全屏 canvas 抢事件
    toolbar.addEventListener('touchstart', function (evt) { evt.stopPropagation(); }, { passive: true });
    tipPanel.addEventListener('touchstart', function (evt) { evt.stopPropagation(); }, { passive: true });
    materialPanel.addEventListener('touchstart', function (evt) { evt.stopPropagation(); }, { passive: true });
    lookBar.addEventListener('touchstart', function (evt) { evt.stopPropagation(); }, { passive: true });
  }

  function bootApp() {
    renderLooks();
    renderToolbar();
    renderTips();
    renderFonts();
    bindTextModal();
    bindPointer();
    syncChrome();
    var tasks = [];
    SCENES.forEach(function (sc) {
      sc.looks.forEach(function (lk) { tasks.push(loadImage(lk.src)); });
    });
    // 笔顺数据与风景图并行加载；打字压痕依赖笔顺中心线雕刻
    tasks.push(window.LandscapeTextInk.loadStrokeData());
    Promise.all(tasks).then(function () {
      return loadImage(look().src);
    }).then(function (img) {
      photo = img;
      boot.classList.add('hidden');
      resize();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootApp);
  else bootApp();
})();
