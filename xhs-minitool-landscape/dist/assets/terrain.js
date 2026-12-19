(function (global) {
  'use strict';

  function hash2(x, y) {
    var qx = x * 0.1031;
    var qy = y * 0.1031;
    var qz = (x + y) * 0.1031;
    var fx = qx - Math.floor(qx);
    var fy = qy - Math.floor(qy);
    var fz = qz - Math.floor(qz);
    var dot = fx * (fy + 33.33) + fy * (fz + 33.33) + fz * (fx + 33.33);
    var value = (fx + fy) * (fz + dot);
    return value - Math.floor(value);
  }

  function valueNoise(x, y) {
    var kx = Math.floor(x);
    var ky = Math.floor(y);
    var fx = x - kx;
    var fy = y - ky;
    var ax = fx * fx * (3 - 2 * fx);
    var ay = fy * fy * (3 - 2 * fy);
    var h00 = hash2(kx, ky);
    var h10 = hash2(kx + 1, ky);
    var h01 = hash2(kx, ky + 1);
    var h11 = hash2(kx + 1, ky + 1);
    return (h00 + (h10 - h00) * ax) * (1 - ay) + (h01 + (h11 - h01) * ax) * ay;
  }

  function terrainElevation(x, y) {
    var qx = x * 0.76;
    var qy = y;
    var drift = 5.1 * valueNoise(qx * 0.014, qy * 0.014) + 2.6 * valueNoise(qx * 0.041, qy * 0.041);
    var crust = 0.58 * valueNoise(qx * 0.31, qy * 0.31) + 0.22 * valueNoise(qx * 1.34, qy * 1.34);
    return drift + crust;
  }

  var fieldCache = {};
  function relightFields(cols, rows) {
    var key = cols + 'x' + rows;
    if (fieldCache[key]) return fieldCache[key];
    var terrain = new Float32Array(cols * rows);
    var crystals = new Float32Array(cols * rows);
    var clusters = new Float32Array(cols * rows);
    var y, x, i;
    for (y = 0; y < rows; y++) {
      for (x = 0; x < cols; x++) {
        i = y * cols + x;
        terrain[i] = terrainElevation(x, y);
        crystals[i] = hash2(x * 2.7, y * 2.7) - 0.5;
        clusters[i] = valueNoise(x * 0.41, y * 0.41) - 0.5;
      }
    }
    fieldCache[key] = { terrain: terrain, crystals: crystals, clusters: clusters };
    return fieldCache[key];
  }

  function smoothstep(edge0, edge1, x) {
    var t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function createTerrainRenderer(width, height, grain, background, foregroundStart, material, velvet, sunSide) {
    if (sunSide == null) sunSide = velvet ? 1 : -1;
    var surface = document.createElement('canvas');
    surface.width = Math.ceil(width);
    surface.height = Math.ceil(height);
    var cols = surface.width;
    var rows = surface.height;
    var ctx = surface.getContext('2d');
    ctx.drawImage(background, 0, 0, cols, rows);
    var albedo = ctx.getImageData(0, 0, cols, rows).data;
    ctx.clearRect(0, 0, cols, rows);
    var sand = material === 'sand';
    var foregroundLine = Math.ceil(foregroundStart);
    var bed = new Float32Array(cols * rows);
    var bank = new Float32Array(cols * rows);
    var touchedBy = new Uint32Array(cols * rows);
    var originalDepth = new Float32Array(cols * rows);
    var texture = new Float32Array(cols * rows);
    var staticFields = relightFields(cols, rows);
    var lettering = {};
    var image = ctx.createImageData(cols, rows);
    var radius = Math.max(5, Math.min(velvet ? 14 : 11, cols * (sand ? 0.017 : velvet ? 0.027 : 0.021)));
    var seed = grain;
    var i;
    for (i = 0; i < texture.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      texture[i] = seed / 4294967296;
    }

    var lightDirectionX = 0.75 * sunSide;
    var lightDirectionY = 0.66;
    var grainD = velvet ? 1.95 : 1.55;
    var sunTintR = 1.06;
    var sunTintG = 1.0;
    var sunTintB = 0.94;
    var powderR = 0.47;
    var powderG = 0.57;
    var powderB = 0.77;
    var sunX = lightDirectionX;
    var sunY = lightDirectionY;
    var sunZ = 0.77;
    var sunLen = Math.hypot(sunX, sunY, sunZ);
    var sunNx = sunX / sunLen;
    var sunNy = sunY / sunLen;
    var sunNz = sunZ / sunLen;

    var originalLight = (function () {
      var values = new Float32Array(cols * rows);
      var terrainField = staticFields.terrain;
      var y, x, idx, here, gx, gy, len, diffuse, shadow, s, d, lx, ly, blocker;
      for (y = 0; y < rows; y++) {
        for (x = 0; x < cols; x++) {
          idx = y * cols + x;
          here = terrainField[idx];
          gx = ((x < cols - 1 ? terrainField[idx + 1] : here) - (x > 0 ? terrainField[idx - 1] : here)) * 0.43;
          gy = ((y < rows - 1 ? terrainField[idx + cols] : here) - (y > 0 ? terrainField[idx - cols] : here)) * 0.43;
          len = Math.hypot(-gx, -gy, 1);
          diffuse = Math.max(0, (-gx / len) * sunNx + (-gy / len) * sunNy + (1 / len) * sunNz);
          shadow = 0;
          for (s = 1; s <= 5; s++) {
            d = s * grainD;
            lx = x + Math.round(lightDirectionX * d);
            ly = y + Math.round(lightDirectionY * d);
            if (lx < 0 || ly < 0 || lx >= cols || ly >= rows) continue;
            blocker = terrainField[ly * cols + lx] - here - d * 0.38;
            shadow = Math.max(shadow, smoothstep(0.2, 2.4, blocker));
          }
          values[idx] = diffuse * (1 - shadow * 0.78);
        }
      }
      return values;
    })();

    function stamp(x, y, size, depth, direction, erasing, pass) {
      var distance = erasing ? size * 1.5 : size * (sand ? 1.46 : velvet ? 1.9 : 1.75);
      var vertical = 0.58 + 0.32 * Math.max(0, Math.min(1, (y - foregroundLine) / Math.max(1, height - foregroundLine)));
      var py, px, index, dx, dy, grainNoise, variation, drift, r, lip, profile, prior, compression, extra;
      var cross, along, side, leading, patch, ridge, clumps, tufts, brokenCrest;
      for (py = Math.max(1, foregroundLine, Math.floor(y - distance * vertical)); py < Math.min(rows - 1, y + distance * vertical); py++) {
        for (px = Math.max(1, Math.floor(x - distance)); px < Math.min(cols - 1, x + distance); px++) {
          index = py * cols + px;
          dx = px - x;
          dy = (py - y) / vertical;
          grainNoise = texture[index] - 0.5;
          variation = Math.sin(px * 0.53 + py * 0.38) * 0.038 + Math.sin(px * 0.14 - py * 0.21) * 0.046;
          drift = sand ? variation * 1.65 : variation * (velvet ? 2.1 : 1.55);
          r = Math.hypot(dx, dy) / size + drift + grainNoise * 0.035;
          if (r > distance / size) continue;
          if (erasing) {
            bed[index] = 0;
            bank[index] = 0;
            continue;
          }
          if (r < 0.96) {
            lip = Math.min(1, (0.96 - r) * (sand ? 2.75 : velvet ? 2.8 : 4.1));
            profile = sand ? lip : lip * lip * (3 - 2 * lip);
            if (touchedBy[index] !== pass) {
              touchedBy[index] = pass;
              originalDepth[index] = bed[index];
            }
            prior = -originalDepth[index];
            compression = depth * profile * (1 + grainNoise * 0.16);
            extra = prior > 0.2 ? Math.min(1.35, compression * 0.48) : compression;
            bed[index] = Math.min(bed[index], -Math.min(5.8, prior + extra));
            if (r < 0.81) bank[index] = 0;
            continue;
          }
          cross = direction ? (dx * direction.y - dy * direction.x) / size : 0.7;
          along = direction ? (dx * direction.x + dy * direction.y) / size : 0;
          side = Math.min(1, Math.abs(cross) + 0.16);
          leading = Math.max(0, along - 0.3);
          patch = 0.73 + 0.27 * Math.sin(px * 0.22 + py * 0.29);
          ridge = Math.max(0, 1 - Math.abs(r - 1.12) / (sand ? 0.46 : velvet ? 0.55 : 0.39));
          clumps = 0.46 + texture[index] * 0.29 + leading * 0.4;
          tufts = velvet ? 0.78 + 0.33 * Math.sin(px * 0.39 + py * 0.33) * Math.cos(py * 0.52) : 1;
          brokenCrest = sand
            ? Math.max(0.18, patch * (0.79 + 0.47 * Math.sin(px * 0.67 - py * 0.72)))
            : patch * tufts * (0.92 + 0.29 * Math.sin(px * 0.61 - py * 0.55));
          bank[index] = Math.max(bank[index], depth * (sand ? 0.7 : velvet ? 0.79 : 0.68) * ridge * side * brokenCrest * clumps);
        }
      }
    }

    function sculpt(stroke, pass) {
      var points = stroke.points;
      if (!points || !points.length) return;
      var erasing = stroke.tool === 'eraser';
      var tipSize = stroke.size || 1;
      var toolRadius = radius * (erasing ? 1.4 : tipSize);
      var first = points[0];
      function force(sample) { return sample.pressure != null ? sample.pressure : 0.45; }
      function reach(y) {
        return 0.69 + 0.39 * Math.max(0, Math.min(1, (y * height - foregroundLine) / Math.max(1, height - foregroundLine)));
      }
      var starter = toolRadius * reach(first.y) * (0.76 + 0.32 * force(first));
      var dwell = 1.7 * (1 - Math.exp(-((stroke.hold || 0) / 260)));
      var entryDepth = 0.91 + 1.35 * force(first) + dwell;
      stamp(first.x * width, first.y * height, starter, entryDepth, null, erasing, pass);
      var i, from, to, dx, dy, distance, speed, slow, direction, steps, step, t, pressure, y, travel, size, depth;
      for (i = 1; i < points.length; i++) {
        from = points[i - 1];
        to = points[i];
        dx = (to.x - from.x) * width;
        dy = (to.y - from.y) * height;
        distance = Math.hypot(dx, dy);
        if (!distance) continue;
        speed = distance / Math.max(4, (to.time || 0) - (from.time || 0));
        slow = 1 / (1 + speed * 1.8);
        direction = { x: dx / distance, y: dy / distance };
        steps = Math.ceil(distance / (toolRadius * 0.23));
        for (step = 1; step <= steps; step++) {
          t = step / steps;
          pressure = force(from) * (1 - t) + force(to) * t;
          y = from.y + (to.y - from.y) * t;
          travel = Math.min(1, (i - 1 + t) / 3);
          size = toolRadius * reach(y) * (0.68 + 0.34 * pressure + 0.24 * slow);
          depth = (0.85 + 1.53 * pressure + 1.72 * slow) * (0.68 + 0.32 * travel);
          stamp(from.x * width + dx * t, y * height, size, depth, direction, erasing, pass);
        }
      }
    }

    function shade() {
      var terrainField = staticFields.terrain;
      var crystalsField = staticFields.crystals;
      var clustersField = staticFields.clusters;
      var y, x, i, depth, ridge, pixel, here, heightHere, heightLeft, heightRight, heightAbove, heightBelow;
      var gradX, gradY, normalLen, diffuse, shadow, s, d, lx, ly, li, blocker, groove, ridgeS, changedDirect;
      var localChange, compression, displaced, coverage, depthDarkening, looseGrain, r0, g0, b0;
      var trench, grains, nearbyX, nearbyY, nearbyRidge, bankShadow, sandGrain, sunlitBank, sandLight;
      var r, g, b, mixT, tintLight, softCrest;
      for (y = 1; y < rows - 1; y++) {
        for (x = 1; x < cols - 1; x++) {
          i = y * cols + x;
          depth = bed[i];
          ridge = bank[i];
          if (!depth && !ridge) continue;
          pixel = i * 4;
          here = terrainField[i];
          heightHere = here + ridge + depth;
          heightLeft = x > 0 ? terrainField[i - 1] + bank[i - 1] + bed[i - 1] : heightHere;
          heightRight = x < cols - 1 ? terrainField[i + 1] + bank[i + 1] + bed[i + 1] : heightHere;
          heightAbove = y > 0 ? terrainField[i - cols] + bank[i - cols] + bed[i - cols] : heightHere;
          heightBelow = y < rows - 1 ? terrainField[i + cols] + bank[i + cols] + bed[i + cols] : heightHere;
          gradX = (heightRight - heightLeft) * 0.43;
          gradY = (heightBelow - heightAbove) * 0.43;
          normalLen = Math.sqrt(gradX * gradX + gradY * gradY + 1);
          diffuse = Math.max(0, (-gradX / normalLen) * sunNx + (-gradY / normalLen) * sunNy + (1 / normalLen) * sunNz);
          shadow = 0;
          for (s = 1; s <= 5; s++) {
            d = s * grainD;
            lx = x + Math.round(lightDirectionX * d);
            ly = y + Math.round(lightDirectionY * d);
            if (lx < 0 || ly < 0 || lx >= cols || ly >= rows) continue;
            li = ly * cols + lx;
            blocker = terrainField[li] + bank[li] + bed[li] - heightHere - d * 0.38;
            shadow = Math.max(shadow, smoothstep(0.2, 2.4, blocker));
          }
          groove = smoothstep(0.35, 4.8, -depth);
          ridgeS = smoothstep(0.14, 2.0, ridge);
          changedDirect = diffuse * (1 - shadow * 0.78);
          localChange = Math.max(-0.58, Math.min(0.46, changedDirect - originalLight[i]));
          compression = smoothstep(0.04, 1.2, -depth);
          displaced = smoothstep(0.04, 1.5, ridge);
          coverage = Math.max(compression, displaced);
          depthDarkening = (velvet ? 0.29 : 0.31) * groove * compression;
          looseGrain = (crystalsField[i] * 0.058 + clustersField[i] * 0.061) * Math.max(ridgeS, groove * 0.6);
          r0 = albedo[pixel];
          g0 = albedo[pixel + 1];
          b0 = albedo[pixel + 2];
          if (sand) {
            trench = smoothstep(0.08, 2.5, -depth);
            grains = smoothstep(0.16, 1.4, ridge);
            nearbyX = Math.round(x + lightDirectionX * 4);
            nearbyY = Math.round(y + lightDirectionY * 4);
            nearbyRidge = nearbyX >= 0 && nearbyY >= 0 && nearbyX < cols && nearbyY < rows
              ? smoothstep(0.14, 2.0, bank[nearbyY * cols + nearbyX])
              : 0;
            bankShadow = smoothstep(0.07, 1.5, nearbyRidge) * shadow * (1 - coverage * 0.5);
            sandGrain = (crystalsField[i] * 0.3 + clustersField[i] * 0.22) * Math.max(grains, trench * 0.66);
            sunlitBank = grains * (0.035 + Math.max(0, localChange) * 0.4);
            sandLight = 1 - trench * 0.34 + localChange * 0.69 * coverage + sandGrain - bankShadow * 0.27;
            image.data[pixel] = Math.max(0, Math.min(255, r0 * sandLight + sunlitBank * 255));
            image.data[pixel + 1] = Math.max(0, Math.min(255, g0 * sandLight + sunlitBank * 255 * 0.78));
            image.data[pixel + 2] = Math.max(0, Math.min(255, b0 * sandLight + sunlitBank * 255 * 0.48));
            image.data[pixel + 3] = 255;
            continue;
          }
          r = r0 * (1 - depthDarkening);
          g = g0 * (1 - depthDarkening);
          b = b0 * (1 - depthDarkening);
          if (velvet) {
            mixT = groove * 0.48;
            r += (powderR * 255 - r) * mixT;
            g += (powderG * 255 - g) * mixT;
            b += (powderB * 255 - b) * mixT;
          }
          tintLight = localChange * (velvet ? 0.35 : 0.52) * coverage + looseGrain;
          r += r * sunTintR * tintLight;
          g += g * sunTintG * tintLight;
          b += b * sunTintB * tintLight;
          if (velvet) {
            softCrest = ridgeS * smoothstep(0.015, 0.37, localChange);
            r += softCrest * 0.085 * 255;
            g += softCrest * 0.085 * 255 * 0.93;
            b += softCrest * 0.085 * 255 * 0.82;
          }
          image.data[pixel] = Math.max(0, Math.min(255, r));
          image.data[pixel + 1] = Math.max(0, Math.min(255, g));
          image.data[pixel + 2] = Math.max(0, Math.min(255, b));
          image.data[pixel + 3] = 255;
        }
      }
    }

    function render(strokes, output) {
      bed.fill(0);
      bank.fill(0);
      touchedBy.fill(0);
      image.data.fill(0);
      var currentText = null;
      var s;
      for (s = strokes.length - 1; s >= 0; s--) {
        if (strokes[s].tool === 'text') { currentText = strokes[s]; break; }
      }
      strokes.forEach(function (stroke, index) {
        if (stroke.tool === 'text') {
          if (stroke !== currentText) return;
          var key = stroke.text + '|' + (stroke.style || 'natural');
          var ink = lettering[key];
          if (!ink) {
            ink = window.LandscapeTextInk.createTextInk(stroke.text, stroke.style || 'natural', width, height, {
              sand: sand,
              velvet: velvet,
              foregroundLine: foregroundLine
            });
            lettering[key] = ink;
          }
          var reveal = window.LandscapeTextInk.revealOpacity;
          ink.points.forEach(function (p) {
            var opacity = reveal(p.at, stroke.progress);
            if (opacity <= 0.01) return;
            if (p.x < 1 || p.x >= cols - 1 || p.y < foregroundLine || p.y >= rows - 1) return;
            var i2 = p.y * cols + p.x;
            var grain = (0.8 + texture[i2] * 0.4) * opacity;
            bed[i2] = Math.min(bed[i2], -p.depth * grain);
            bank[i2] = p.depth * grain > 2 ? 0 : Math.max(bank[i2], p.ridge * grain);
          });
          return;
        }
        if (stroke.tool === 'stamp') {
          stamp(stroke.x * width, stroke.y * height, radius * 1.8, 2.2, null, false, index + 1);
          return;
        }
        sculpt(stroke, index + 1);
      });

      shade();
      ctx.putImageData(image, 0, 0);
      output.drawImage(surface, 0, 0, width, height);
    }
    render.clearLettering = function () { lettering = {}; };
    return render;
  }

  global.LandscapeTerrain = { createTerrainRenderer: createTerrainRenderer };
})(window);
