import { Injectable } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { CallOptions } from '@open-dy/ai_coding_sdk/openapi';
import { moderateImage } from './image-moderation';
import { moderateWriting } from './text-moderation';

/**
 * hanzi-writer-data@2.0.1 的笔顺数据（Arphic 授权随包保留）。
 * 该包按字提供独立 JSON 文件（如 `你.json`），采用逐字按需读取：
 * - 优先解析包内实际文件路径，不拼接可变 require 字符串（保持 ESM import 形态）；
 * - 缺字时按交接包约定返回空结果（前端回退到系统字体书写）。
 */
const requireModule = createRequire(__filename);

function resolveHanziPackageDir(): string | null {
  try {
    return path.dirname(requireModule.resolve('hanzi-writer-data/package.json'));
  } catch {
    return null;
  }
}

@Injectable()
export class WritingService {
  private packageDir: string | null | undefined;

  async checkWriting(text: unknown, options: CallOptions) {
    if (typeof text !== 'string' || text.length > 120 || !text.replace(/[\s\p{Cf}]/gu, '') ||
        Array.from(text.replace(/\r?\n/gu, '')).length > 48) {
      return { status: 'invalid' } as const;
    }
    const status = await moderateWriting(text, options);
    if (status !== 'approved') return { status };
    return { status, text, strokes: await this.getStrokeData(text) };
  }

  async checkImage(imageData: unknown, options: CallOptions) {
    if (typeof imageData !== 'string' || !imageData.trim()) {
      return { status: 'invalid' } as const;
    }
    const status = await moderateImage(imageData, options);
    return { status } as const;
  }

  async getStrokeData(text: unknown): Promise<Record<string, number[][][]>> {
    if (typeof text !== 'string') return {};
    const unique = new Set(
      Array.from(text)
        .slice(0, 64)
        .filter((character) => /^\p{Script=Han}$/u.test(character)),
    );
    const result: Record<string, number[][][]> = {};
    if (!unique.size) return result;

    if (this.packageDir === undefined) {
      this.packageDir = resolveHanziPackageDir();
      if (!this.packageDir) {
        console.warn('[writing] hanzi-writer-data package not resolvable');
      }
    }
    if (!this.packageDir) return result;

    for (const character of unique) {
      try {
        const raw = await readFile(path.join(this.packageDir, `${character}.json`), 'utf8');
        const data = JSON.parse(raw) as { medians?: number[][][] };
        if (Array.isArray(data.medians) && data.medians.length) {
          result[character] = data.medians;
        }
      } catch {
        // 缺字兜底：保留空结果，前端用字体书写该字。
      }
    }
    return result;
  }
}
