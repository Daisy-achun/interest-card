(function (global) {
  'use strict';

  function seeded(seed) {
    return function () {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  function glow(ctx, x, y, radius, center, edge) {
    var gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, center);
    gradient.addColorStop(1, edge);
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function drawBackdrop(ctx, image, width, height) {
    var scale = Math.max(width / image.width, height / image.height);
    var dw = image.width * scale;
    var dh = image.height * scale;
    ctx.drawImage(image, (width - dw) / 2, (height - dh) / 2, dw, dh);
  }

  function makeLayer(width, height) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(width));
    canvas.height = Math.max(1, Math.ceil(height));
    return { canvas: canvas, ctx: canvas.getContext('2d') };
  }

  function buildFog(width, height, grain, photo) {
    var backdrop = makeLayer(width, height);
    var fog = makeLayer(width, height);
    var random = seeded(grain);
    var ctx = backdrop.ctx;
    if (photo) drawBackdrop(ctx, photo, width, height);
    else {
      var sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, '#111b36');
      sky.addColorStop(0.58, '#26344e');
      sky.addColorStop(1, '#171f32');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);
    }

    var haze = fog.ctx;
    haze.save();
    haze.globalAlpha = 0.52;
    var i, downsample, temp;
    for (i = 0; i < 3; i++) {
      downsample = 0.12 + i * 0.1;
      temp = makeLayer(width * downsample, height * downsample);
      temp.ctx.drawImage(backdrop.canvas, 0, 0, temp.canvas.width, temp.canvas.height);
      haze.drawImage(temp.canvas, -width * 0.02, -height * 0.02, width * 1.04, height * 1.04);
    }
    haze.restore();

    var gradient = haze.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, 'rgba(168,182,198,0.52)');
    gradient.addColorStop(0.63, 'rgba(160,170,184,0.55)');
    gradient.addColorStop(1, 'rgba(139,155,169,0.56)');
    haze.fillStyle = gradient;
    haze.fillRect(0, 0, width, height);

    for (i = 0; i < width * height * 0.035; i++) {
      var x = random() * width;
      var y = random() * height;
      var size = 0.28 + random() * 0.85;
      haze.fillStyle = i % 2 ? 'rgba(227,244,255,0.21)' : 'rgba(37,59,89,0.31)';
      haze.fillRect(x, y, size, size);
    }

    for (i = 0; i < 145; i++) {
      x = random() * width;
      y = random() * height;
      size = 0.55 + Math.pow(random(), 4) * 5.3;
      if (i % 7 === 0) {
        var trail = haze.createLinearGradient(x, y - 20, x, y);
        trail.addColorStop(0, 'rgba(212,230,247,0)');
        trail.addColorStop(1, 'rgba(212,230,247,0.42)');
        haze.fillStyle = trail;
        haze.fillRect(x - 0.55, y - 20, 1.1, 20);
      }
      haze.beginPath();
      haze.ellipse(x, y, size * 0.69, size, 0.12, 0, Math.PI * 2);
      haze.fillStyle = 'rgba(51,72,97,0.38)';
      haze.fill();
      haze.beginPath();
      haze.ellipse(x - 0.19 * size, y + 0.3 * size, size * 0.42, size * 0.25, 0.12, 0, Math.PI * 2);
      haze.fillStyle = 'rgba(226,240,250,0.73)';
      haze.fill();
    }
    return { backdrop: backdrop.canvas, fog: fog.canvas };
  }

  function wipeFog(ctx, points, width, height, brush, skipFirst) {
    if (!points || !points.length) return;
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    function mark(x, y, size) {
      ctx.beginPath();
      ctx.ellipse(x, y, size, size * 0.84, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.88)';
      ctx.beginPath();
      ctx.ellipse(x, y + 0.6, size * 0.79, size * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.38)';
    }
    var first = points[0];
    if (!skipFirst) mark(first.x * width, first.y * height, brush * 0.52);
    var i, from, to, dx, dy, distance, speed, slow, size, steps, step, t;
    for (i = 1; i < points.length; i++) {
      from = points[i - 1];
      to = points[i];
      dx = (to.x - from.x) * width;
      dy = (to.y - from.y) * height;
      distance = Math.hypot(dx, dy);
      speed = distance / Math.max(4, (to.time || 0) - (from.time || 0));
      slow = 1 / (1 + speed * 2);
      size = brush * (0.36 + 0.18 * slow + 0.1 * (to.pressure != null ? to.pressure : 0.45));
      steps = Math.ceil(distance / 2);
      for (step = 1; step <= steps; step++) {
        t = step / steps;
        mark(from.x * width + dx * t, from.y * height + dy * t, size * (1 + 0.05 * Math.sin(i + t)));
      }
    }
    ctx.beginPath();
    ctx.moveTo(first.x * width, first.y * height + 1.3);
    for (i = 1; i < points.length; i++) {
      var previous = points[i - 1];
      var point = points[i];
      ctx.quadraticCurveTo(
        previous.x * width,
        previous.y * height + 1.3,
        ((previous.x + point.x) * width) / 2,
        ((previous.y + point.y) * height) / 2 + 1.3
      );
    }
    var last = points[points.length - 1];
    ctx.lineTo(last.x * width + 0.01, last.y * height + 1.3);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brush * 0.21;
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.stroke();
  }

  function eraseTrace(ctx, points, width, height, brush) {
    if (!points || !points.length) return;
    var first = points[0];
    ctx.beginPath();
    ctx.moveTo(first.x * width, first.y * height);
    var i, previous, point;
    for (i = 1; i < points.length; i++) {
      previous = points[i - 1];
      point = points[i];
      ctx.quadraticCurveTo(
        previous.x * width,
        previous.y * height,
        ((previous.x + point.x) * width) / 2,
        ((previous.y + point.y) * height) / 2
      );
    }
    var last = points[points.length - 1];
    ctx.lineTo(last.x * width + 0.01, last.y * height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brush;
    ctx.strokeStyle = '#000';
    ctx.globalCompositeOperation = 'destination-out';
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  function stampMask(kind, x, y, width, height) {
    var mask = document.createElement('canvas');
    mask.width = Math.ceil(width);
    mask.height = Math.ceil(height);
    var mctx = mask.getContext('2d');
    var cx = x * width;
    var cy = y * height;
    var r = Math.min(width, height) * 0.045;
    mctx.fillStyle = '#fff';
    mctx.beginPath();
    if (kind === 'heart') {
      mctx.moveTo(cx, cy + r * 0.35);
      mctx.bezierCurveTo(cx - r * 1.2, cy - r * 0.55, cx - r * 1.1, cy - r * 1.35, cx, cy - r * 0.55);
      mctx.bezierCurveTo(cx + r * 1.1, cy - r * 1.35, cx + r * 1.2, cy - r * 0.55, cx, cy + r * 0.35);
    } else if (kind === 'star') {
      var i, ang, rad;
      for (i = 0; i < 5; i++) {
        ang = -Math.PI / 2 + i * Math.PI * 2 / 5;
        rad = i === 0 ? r : r;
        mctx[i ? 'lineTo' : 'moveTo'](cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
        ang += Math.PI / 5;
        mctx.lineTo(cx + Math.cos(ang) * rad * 0.42, cy + Math.sin(ang) * rad * 0.42);
      }
      mctx.closePath();
    } else {
      mctx.arc(cx, cy, r, 0, Math.PI * 2);
    }
    mctx.fill();
    return mask;
  }

  function createRainRenderer(width, height, grain, photo) {
    var layers = buildFog(width, height, grain, photo);
    var marks = makeLayer(width, height);
    var wipe = makeLayer(width, height);
    var brush = Math.max(12, Math.min(21, Math.min(width, height) * 0.045));
    var lettering = {};

    function render(strokes, output) {
      var drawn = marks.ctx;
      drawn.clearRect(0, 0, width, height);
      var latestText = null;
      var s;
      for (s = strokes.length - 1; s >= 0; s--) {
        if (strokes[s].tool === 'text') { latestText = strokes[s]; break; }
      }
      strokes.forEach(function (stroke) {
        if (stroke.tool === 'eraser' && stroke.points) {
          eraseTrace(drawn, stroke.points, width, height, brush + 15);
          return;
        }
        if (stroke.tool === 'pen' && stroke.points) {
          wipeFog(drawn, stroke.points, width, height, brush * (stroke.size || 1));
          return;
        }
        if (stroke.tool === 'stamp') {
          var sm = stampMask(stroke.kind, stroke.x, stroke.y, width, height);
          drawn.drawImage(sm, 0, 0);
          return;
        }
        if (stroke.tool === 'text' && stroke === latestText) {
          var key = stroke.text + '|' + (stroke.style || 'natural');
          var ink = lettering[key];
          if (!ink) {
            ink = window.LandscapeTextInk.createTextInk(stroke.text, stroke.style || 'natural', width, height, { rain: true });
            lettering[key] = ink;
          }
          var reveal = window.LandscapeTextInk.revealOpacity;
          var pixels = drawn.getImageData(0, 0, width, height);
          ink.points.forEach(function (p) {
            var opacity = reveal(p.at, stroke.progress);
            if (opacity <= 0.01) return;
            if (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) return;
            var idx = (Math.floor(p.y) * width + Math.floor(p.x)) * 4;
            pixels.data[idx + 3] = Math.max(
              pixels.data[idx + 3],
              Math.min(255, Math.round(255 * opacity * (p.alpha || 1)))
            );
          });
          drawn.putImageData(pixels, 0, 0);
        }
      });

      var mist = wipe.ctx;
      mist.clearRect(0, 0, width, height);
      mist.drawImage(layers.fog, 0, 0, width, height);
      mist.globalCompositeOperation = 'destination-out';
      mist.drawImage(marks.canvas, 0, 0, width, height);
      mist.globalCompositeOperation = 'source-over';

      output.drawImage(layers.backdrop, 0, 0, width, height);
      output.drawImage(wipe.canvas, 0, 0, width, height);
    }
    render.clearLettering = function () { lettering = {}; };
    return render;
  }

  global.LandscapeRain = { createRainRenderer: createRainRenderer };
})(window);
