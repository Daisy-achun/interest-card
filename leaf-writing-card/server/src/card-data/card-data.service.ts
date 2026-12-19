import { Injectable } from '@nestjs/common';
import type { CardData } from './card-data.types';

const DEFAULT_CARD_DATA: CardData = {
  contractVersion: '1.0.0',
  displayMode: 'initial',
  views: {
    initial: {
      title: '从一件小事开始',
      subtitle: 'FOR YOU / TODAY',
      highlight: '选一件此刻最想完成的小事，把注意力留给真正重要的内容。',
    },
    expanded: {
      title: '今日建议',
      body: '把计划收敛成一个动作，再给自己十分钟不被打扰的时间。',
      tags: ['兴趣卡', 'CardDataModel', '可替换内容'],
    },
  },
  userState: {
    hasExpanded: false,
  },
  meta: {
    source: 'default',
  },
};

@Injectable()
export class CardDataService {
  /**
   * 组装 CardData payload。业务实现时在此读取 DB/LLM/OpenAPI，填充全部 views。
   * 返回值须符合 opencard/card-data/types.ts；未实现业务逻辑时返回 DEFAULT_CARD_DATA。
   */
  buildCardData(_openId?: string, _delegateToken?: string): CardData {
    return DEFAULT_CARD_DATA;
  }

  buildDyCardResponse(openId?: string, delegateToken?: string): { success: boolean; data: string } {
    try {
      const payload = this.buildCardData(openId, delegateToken);
      return {
        success: true,
        data: JSON.stringify(payload),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '获取卡片数据失败';
      console.error('[CardData] build failed:', error);
      return {
        success: false,
        data: JSON.stringify({ error: message }),
      };
    }
  }
}
