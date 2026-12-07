/**
 * SVG path 解析器：把素材的 path 字符串解析为命令序列，
 * 供 Canvas 2D 逐步 moveTo/lineTo/bezierCurveTo 绘制（平台端无 Path2D）。
 * 指令集覆盖素材表实际用到的 M/m/L/l/H/h/V/v/C/c/S/s/Q/q/T/t/A/a/Z/z。
 */

export interface PathCommand {
  cmd: string;
  args: number[];
}

export function parseSvgPath(path: string): PathCommand[] {
  const commands: PathCommand[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])((?:-?[\d.]+(?:e[-+]?\d+)?[\s,]*)*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(path))) {
    const cmd = match[1].toUpperCase();
    const args = (match[2] || '')
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
      .filter((value) => Number.isFinite(value));
    commands.push({ cmd, args });
  }
  return commands;
}

/** 按命令序列在 ctx 上描出 path（lineWidth/strokeStyle 由调用方设置） */
export function strokeSvgPath(
  ctx: CanvasRenderingContext2D,
  commands: PathCommand[],
  scale: number,
  offsetX = 0,
  offsetY = 0,
): void {
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  ctx.beginPath();
  for (const { cmd, args } of commands) {
    switch (cmd) {
      case 'M': {
        for (let i = 0; i + 1 < args.length; i += 2) {
          x = args[i];
          y = args[i + 1];
          if (i === 0) {
            startX = x;
            startY = y;
            ctx.moveTo(offsetX + x * scale, offsetY + y * scale);
          } else {
            ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
          }
        }
        break;
      }
      case 'L': {
        for (let i = 0; i + 1 < args.length; i += 2) {
          x = args[i];
          y = args[i + 1];
          ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
        }
        break;
      }
      case 'H': {
        for (let i = 0; i < args.length; i++) {
          x = args[i];
          ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
        }
        break;
      }
      case 'V': {
        for (let i = 0; i < args.length; i++) {
          y = args[i];
          ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
        }
        break;
      }
      case 'C': {
        for (let i = 0; i + 5 < args.length; i += 6) {
          const c1x = args[i];
          const c1y = args[i + 1];
          const c2x = args[i + 2];
          const c2y = args[i + 3];
          x = args[i + 4];
          y = args[i + 5];
          ctx.bezierCurveTo(
            offsetX + c1x * scale,
            offsetY + c1y * scale,
            offsetX + c2x * scale,
            offsetY + c2y * scale,
            offsetX + x * scale,
            offsetY + y * scale,
          );
        }
        break;
      }
      case 'S': {
        for (let i = 0; i + 3 < args.length; i += 4) {
          const c2x = args[i];
          const c2y = args[i + 1];
          x = args[i + 2];
          y = args[i + 3];
          ctx.quadraticCurveTo(
            offsetX + c2x * scale,
            offsetY + c2y * scale,
            offsetX + x * scale,
            offsetY + y * scale,
          );
        }
        break;
      }
      case 'Q': {
        for (let i = 0; i + 3 < args.length; i += 4) {
          const cx = args[i];
          const cy = args[i + 1];
          x = args[i + 2];
          y = args[i + 3];
          ctx.quadraticCurveTo(
            offsetX + cx * scale,
            offsetY + cy * scale,
            offsetX + x * scale,
            offsetY + y * scale,
          );
        }
        break;
      }
      case 'T': {
        for (let i = 0; i + 1 < args.length; i += 2) {
          x = args[i];
          y = args[i + 1];
          ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
        }
        break;
      }
      case 'A': {
        for (let i = 0; i + 6 < args.length; i += 7) {
          x = args[i + 5];
          y = args[i + 6];
          ctx.lineTo(offsetX + x * scale, offsetY + y * scale);
        }
        break;
      }
      case 'Z': {
        ctx.closePath();
        x = startX;
        y = startY;
        break;
      }
      default:
        break;
    }
  }
  ctx.stroke();
}
