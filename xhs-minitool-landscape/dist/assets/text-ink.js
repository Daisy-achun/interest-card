(function (global) {
  'use strict';

  function getStrokeData() {
    return (global.LandscapeStrokes && typeof global.LandscapeStrokes === 'object')
      ? global.LandscapeStrokes
      : {};
  }

  function revealOpacity(at, progress) {
    if (progress === undefined || at === undefined) return 1;
    return Math.max(0, Math.min(1, (progress - at) * 8));
  }

  function fontFor(material, style) {
    if (style === 'soft') return '"SnowHand","PingFang SC","Hiragino Sans GB",KaiTi,"Kaiti SC",serif';
    if (style === 'ink') return '"SandHand",KaiTi,"Kaiti SC",serif';
    if (material === 'sand') return '"SandHand",KaiTi,"Kaiti SC",serif';
    return '"LetterHand",KaiTi,"Kaiti SC","STKaiti",serif';
  }

  function snowTextLines(value, limit) {
    return String(value || '')
      .trim()
      .split(/\r?\n/)
      .reduce(function (lines, line) {
        var characters = Array.from(line.trim());
        while (characters.length) lines.push(characters.splice(0, limit).join(''));
        return lines;
      }, [])
      .filter(Boolean);
  }

  function writingSamples(medians, preserveAspect) {
    if (!medians || !medians.length) return [];
    var points = [];
    var i, j;
    for (i = 0; i < medians.length; i++) {
      for (j = 0; j < medians[i].length; j++) points.push(medians[i][j]);
    }
    if (!points.length) return [];
    var xs = points.map(function (p) { return p[0]; });
    var ys = points.map(function (p) { return p[1]; });
    var minX = Math.min.apply(null, xs);
    var maxY = Math.max.apply(null, ys);
    var dx = Math.max(1, Math.max.apply(null, xs) - minX);
    var dy = Math.max(1, maxY - Math.min.apply(null, ys));
    var extent = Math.max(dx, dy);
    var scaleX = preserveAspect ? extent : dx;
    var scaleY = preserveAspect ? extent : dy;
    var padX = (1 - dx / scaleX) / 2;
    var padY = (1 - dy / scaleY) / 2;
    var samples = [];
    medians.forEach(function (stroke, index) {
      var parts = [];
      var k;
      for (k = 1; k < stroke.length; k++) {
        parts.push(Math.hypot(stroke[k][0] - stroke[k - 1][0], stroke[k][1] - stroke[k - 1][1]));
      }
      var length = parts.reduce(function (sum, value) { return sum + value; }, 0);
      var travelled = 0;
      for (k = 1; k < stroke.length; k++) {
        var x = stroke[k][0];
        var y = stroke[k][1];
        var a = stroke[k - 1][0];
        var b = stroke[k - 1][1];
        var n = Math.max(1, Math.ceil(parts[k - 1] / 38));
        var t, j2;
        for (j2 = 0; j2 <= n; j2++) {
          t = j2 / n;
          samples.push([
            (a + (x - a) * t - minX) / scaleX + padX,
            (maxY - b - (y - b) * t) / scaleY + padY,
            index + ((travelled + parts[k - 1] * t) / Math.max(1, length)) * 0.87
          ]);
        }
        travelled += parts[k - 1];
      }
    });
    return samples;
  }

  function phaseAt(samples, x, y, fallback) {
    var best = Infinity;
    var phase = fallback;
    var i, sx, sy, at, distance;
    for (i = 0; i < samples.length; i++) {
      sx = samples[i][0];
      sy = samples[i][1];
      at = samples[i][2];
      distance = (sx - x) * (sx - x) + (sy - y) * (sy - y);
      if (distance < best) {
        best = distance;
        phase = at;
      }
    }
    return phase;
  }

  function strokeCount(text, data) {
    return Array.from(String(text || '').replace(/\r?\n/g, '')).reduce(function (total, ch) {
      return total + ((data[ch] && data[ch].length) || 1);
    }, 0);
  }

  function loadStrokeData() {
    return Promise.resolve(getStrokeData());
  }

  /**
   * 对齐抖音 createSnowTextRelief：有笔顺则沿中心线 markInk 雕刻；
   * 无笔顺时 fillText 兜底，并用邻域算沟槽/沙脊。
   */
  function createTextInk(text, style, width, height, options) {
    options = options || {};
    var sand = !!options.sand;
    var velvet = !!options.velvet;
    var rain = !!options.rain;
    var material = sand ? 'sand' : rain ? 'rain' : 'snow';
    var foregroundLine = options.foregroundLine || 0;
    var data = options.strokeData || getStrokeData();
    var profiles = {
      natural: { width: 0.79, height: 0.73, weight: 1, lean: 0, taper: 0.36, sway: 1 },
      soft: { width: 0.88, height: 0.67, weight: 1.62, lean: 0, taper: 0.10, sway: 0.38 },
      ink: { width: 0.68, height: 0.85, weight: 0.67, lean: 0.17, taper: 0.55, sway: 0.43 },
      casual: { width: 0.85, height: 0.76, weight: 0.88, lean: -0.13, taper: 0.31, sway: 1.55 }
    };
    var profile = profiles[style] || profiles.natural;
    var font = fontFor(material, style || 'natural');
    var lines = snowTextLines(text, sand ? 10 : 7);
    if (!lines.length) return { points: [], steps: 0 };

    var probe = document.createElement('canvas').getContext('2d');
    var short = lines.length <= 2 && lines.every(function (line) { return Array.from(line).length <= 4; });
    var maxSize = velvet && short
      ? Math.min(133, width * 0.32, height * 0.16)
      : Math.min(65, width * (sand ? 0.14 : 0.17), height * 0.085);
    probe.font = '400 ' + maxSize + 'px ' + font;
    var longest = 0;
    var li;
    for (li = 0; li < lines.length; li++) longest = Math.max(longest, probe.measureText(lines[li]).width);
    var size = maxSize * Math.min(1, (width * 0.72) / Math.max(1, longest));
    var leading = size * (velvet && short ? 1.11 : 1.27);
    var slantMargin = width * 0.034;
    var angle = velvet ? -0.105 : -0.06;

    var mask = document.createElement('canvas');
    mask.width = Math.ceil(width);
    mask.height = Math.ceil(leading * lines.length + 2 * slantMargin + 12);
    var ctx = mask.getContext('2d');
    ctx.font = '400 ' + size + 'px ' + font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.4, size * (velvet ? 0.026 : 0.012));
    ctx.fillStyle = '#fff';
    ctx.translate(width / 2, mask.height / 2);
    ctx.rotate(angle);

    var nextGlyph = 0;
    var lineMetrics = lines.map(function (line) {
      var glyphs = Array.from(line);
      var steps = glyphs.map(function (character) {
        var start = nextGlyph;
        var medians = data[character];
        nextGlyph += (medians && medians.length) || 1;
        return { start: start, samples: writingSamples(medians, true) };
      });
      return {
        steps: steps,
        width: ctx.measureText(line).width,
        edges: glyphs.map(function (_, i) { return ctx.measureText(glyphs.slice(0, i + 1).join('')).width; })
      };
    });

    var penTimes = new Float32Array(mask.width * mask.height);
    var pti;
    for (pti = 0; pti < penTimes.length; pti++) penTimes[pti] = Infinity;

    function markInk(x, y, radius, at) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      var cos = Math.cos(angle);
      var sin = Math.sin(angle);
      var cx = width / 2 + x * cos - y * sin;
      var cy = mask.height / 2 + x * sin + y * cos;
      var sy, sx, pixel;
      for (sy = Math.max(0, Math.floor(cy - radius)); sy < Math.min(mask.height, cy + radius); sy++) {
        for (sx = Math.max(0, Math.floor(cx - radius)); sx < Math.min(mask.width, cx + radius); sx++) {
          if (Math.hypot(sx + 0.5 - cx, sy + 0.5 - cy) > radius) continue;
          pixel = sy * mask.width + sx;
          if (at < penTimes[pixel]) penTimes[pixel] = at;
        }
      }
    }

    lines.forEach(function (line, index) {
      var y = leading * (index - (lines.length - 1) / 2);
      var metrics = lineMetrics[index];
      Array.from(line).forEach(function (character, glyph) {
        var left = glyph > 0 ? metrics.edges[glyph - 1] : 0;
        var advance = metrics.edges[glyph] - left;
        var center = left + advance / 2 - metrics.width / 2;
        var start = metrics.steps[glyph].start;
        var samples = metrics.steps[glyph].samples;
        var lean = profile.lean + 0.047 * Math.sin(start * 1.39 + glyph * 0.65);
        var baseline = y + size * 0.047 * Math.sin(start * 1.27 + index * 0.8);
        if (!samples.length) {
          ctx.save();
          ctx.translate(center, baseline);
          ctx.rotate(lean);
          ctx.fillText(character, 0, 0);
          ctx.restore();
          return;
        }
        var span = Math.min(advance * profile.width, size * profile.width);
        var tall = size * (profile.height + 0.05 * Math.sin(start * 0.77));
        var previous = null;
        var si;
        for (si = 0; si < samples.length; si++) {
          var u = samples[si][0];
          var v = samples[si][1];
          var phase = samples[si][2];
          var hash = phase + start * 7;
          var x = center + (u - 0.5) * span + (v - 0.5) * size * lean + size * 0.014 * profile.sway * Math.sin(hash * 10.2);
          var py = baseline + (v - 0.5) * tall + size * 0.013 * profile.sway * Math.cos(hash * 13);
          var at = start + phase;
          var along = (phase % 1) / 0.87;
          var taper = 1 - profile.taper + profile.taper * Math.sin(Math.PI * Math.min(1, along));
          var radius = Math.max(0.48, size * (sand ? 0.02 : 0.03) * profile.weight) * taper * (0.9 + 0.13 * Math.cos(hash * 11));
          if (previous && previous.stroke === Math.floor(phase)) {
            var distance = Math.hypot(x - previous.x, py - previous.y);
            var count = Math.max(1, Math.ceil(distance / (radius * 0.58)));
            var j, t;
            for (j = 1; j < count; j++) {
              t = j / count;
              markInk(
                previous.x + (x - previous.x) * t,
                previous.y + (py - previous.y) * t,
                previous.radius + (radius - previous.radius) * t,
                previous.at + (at - previous.at) * t
              );
            }
          }
          markInk(x, py, radius, at);
          previous = { x: x, y: py, at: at, radius: radius, stroke: Math.floor(phase) };
        }
      });
    });

    var top = rain
      ? Math.round(height * 0.58 - mask.height / 2)
      : Math.max(foregroundLine + 10, Math.round(height * (sand ? 0.65 : velvet ? 0.56 : 0.58) - mask.height / 2));
    var image = ctx.getImageData(0, 0, mask.width, mask.height);
    var pixels = image.data;
    var stride = mask.width;
    var points = [];
    var reach = (size > 90 ? 5 : size > 48 ? 4 : 3) + (velvet ? 2 : 0);
    var neighbors = [];
    var dy, dx, distance;
    for (dy = -reach; dy <= reach; dy++) {
      for (dx = -reach; dx <= reach; dx++) {
        distance = Math.hypot(dx, dy);
        if (distance > 0 && distance <= reach) neighbors.push({ offset: dy * stride + dx, distance: distance });
      }
    }

    var y, x, index, alpha, outer, inside, penTime, n, nearby, weight, variation, roundedFloor, depth, ridge;
    var localX, localY, line, metrics, letterX, match, glyph, startX, within, vertical, step, at;
    var cosA = Math.cos(angle);
    var sinA = Math.sin(angle);

    for (y = reach; y < mask.height - reach; y++) {
      for (x = reach; x < mask.width - reach; x++) {
        index = y * stride + x;
        alpha = pixels[index * 4 + 3] / 255;
        outer = 0;
        inside = 0;
        penTime = penTimes[index];
        for (n = 0; n < neighbors.length; n++) {
          nearby = pixels[(index + neighbors[n].offset) * 4 + 3] / 255;
          weight = 1 - neighbors[n].distance / (reach + 0.7);
          outer = Math.max(outer, nearby * weight);
          if (alpha < 0.5) penTime = Math.min(penTime, penTimes[index + neighbors[n].offset] + neighbors[n].distance * 0.055);
          inside = Math.max(inside, (1 - nearby) * weight);
        }
        if (!alpha && !outer) continue;
        variation = 0.78 + 0.22 * Math.sin(x * 0.4 + y * 0.29) * Math.cos(y * 0.47);
        roundedFloor = velvet ? alpha * alpha * (3 - 2 * alpha) : alpha;
        depth = roundedFloor * (sand ? 2.0 + 2.4 * (1 - inside) : 1.75 + 1.5 * (1 - inside));
        ridge = outer * (1 - alpha) * (sand ? 2.9 : velvet ? 3.35 : 2.7) * variation;
        dx = x - width / 2;
        dy = y - mask.height / 2;
        localX = dx * cosA + dy * sinA;
        localY = -dx * sinA + dy * cosA;
        line = Math.max(0, Math.min(lines.length - 1, Math.round(localY / leading + (lines.length - 1) / 2)));
        metrics = lineMetrics[line];
        letterX = localX + metrics.width / 2;
        match = -1;
        for (n = 0; n < metrics.edges.length; n++) {
          if (letterX <= metrics.edges[n]) { match = n; break; }
        }
        glyph = match < 0 ? metrics.edges.length - 1 : match;
        startX = glyph > 0 ? metrics.edges[glyph - 1] : 0;
        within = Math.max(0, Math.min(1, (letterX - startX) / Math.max(1, metrics.edges[glyph] - startX)));
        vertical = Math.max(0, Math.min(1, localY / leading + (lines.length - 1) / 2 - line + 0.5));
        step = metrics.steps[glyph];
        at = isFinite(penTime) ? penTime : step.start + phaseAt(step.samples, within, vertical, within * 0.58 + vertical * 0.34);
        points.push({ x: x, y: top + y, depth: depth, ridge: ridge, at: at, alpha: Math.max(alpha, outer * 0.35) });
      }
    }

    return {
      points: points,
      steps: Math.max(1, strokeCount(text, data) || nextGlyph || Array.from(String(text).replace(/\n/g, '')).length)
    };
  }

  global.LandscapeTextInk = {
    revealOpacity: revealOpacity,
    createTextInk: createTextInk,
    loadStrokeData: loadStrokeData,
    strokeCount: strokeCount,
    isReady: function () { return !!Object.keys(getStrokeData()).length; }
  };
})(window);
