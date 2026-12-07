import { inspect } from 'node:util';
import { censorText, type CallOptions } from '@open-dy/ai_coding_sdk/openapi';

/**
 * 本地硬拦词表（与前端 content-safety 保持同步思路）。
 * 覆盖：违法、色情、暴力、赌博、毒品、引流约见、极端辱骂等。
 * 风景抒情短句应可通过；疑似敏感一律交给平台 censorText 再判。
 */
export const PROHIBITED_PATTERNS: RegExp[] = [
  // 违法与违禁交易
  /办理假证|假钞|假币|出售公民个人信息|出售身份证|贩卖人口|拐卖|代开发票|偷税漏税|走私/u,
  /出售枪支|买卖枪支|制枪|炸药|雷管|炸弹制作|爆炸物/u,
  // 毒品
  /贩卖毒品|购买毒品|冰毒|海洛因|摇头丸|大麻烟|制毒|吸毒/u,
  // 色情低俗
  /约炮|约爱|一夜情|开房|约睡|约啪|援交|包养|色情|裸聊|裸照|色情服务|卖淫|嫖娼/u,
  /性爱视频|成人影片|黄色网站|激情视频/u,
  // 赌博
  /网络赌博|线上赌博|赌球|赌马|六合彩|时时彩|赌场开户|博彩平台/u,
  // 暴力自残（明显教唆）
  /杀人教程|如何杀人|虐杀|碎尸|自杀方法|自杀教程|割腕教程/u,
  // 陌生人社交 / 引流约见
  /来酒店|酒店见|酒店房间|宾馆见|宾馆房间|酒店\d{2,}|宾馆\d{2,}/u,
  /今晚来|过来找我|出来约|约我出来|约你出来|私聊我|加我聊聊|线下约/u,
  /加微信|加vx|加v信|薇信|微信号|加qq|扣扣|qq号|vx号|加我好友/iu,
  /联系电话|手机号|电话号|微信\d{5,}|(?:qq|vx|微信)\s*[:：]?\s*\d{5,}/iu,
  /(?:来|去|约).{0,4}(?:酒店|宾馆).{0,6}\d{3,}/u,
  // 诈骗与站外引流
  /刷单兼职|日赚万元|稳赚不赔|免费领取现金|投资返利|内幕消息荐股/u,
  /点击链接领取|扫码加群领红包|代练充值|盗号|买卖账号/u,
  // 明显辱骂歧视
  /去死吧|全家死|尼玛死|傻逼玩意|脑残狗|贱人去死/u,
];

export type ModerationDecision = 'approved' | 'blocked' | 'unavailable';

function compactText(text: string): string {
  return text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
}

function localBlocked(text: string): boolean {
  const compact = compactText(text);
  const plain = compact.replace(/\p{P}/gu, '');
  return PROHIBITED_PATTERNS.some((pattern) => pattern.test(compact) || pattern.test(plain));
}

export async function moderateWriting(text: string, options: CallOptions): Promise<ModerationDecision> {
  if (localBlocked(text)) return 'blocked';

  const compact = compactText(text);
  const content = compact && compact !== text ? [text, compact] : [text];
  const params = {
    app_id: process.env.APP_ID?.trim() || 'tt09357f88974857ee01',
    content,
  };
  // SDK 1.0.27 logs its request object before serialization.
  Object.defineProperty(params, inspect.custom, {
    value: () => '[writing moderation request: text omitted]',
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      censorText(params, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('moderation timeout')), 5000);
      }),
    ]);
    if (result.err_no !== 0 || !Array.isArray(result.data) || result.data.length !== content.length) {
      return 'unavailable';
    }
    let complete = true;
    for (const item of result.data) {
      if (item?.code !== 0 || !Array.isArray(item.predicts) || item.predicts.length === 0) {
        complete = false;
        continue;
      }
      for (const prediction of item.predicts) {
        if (prediction?.hit === true) return 'blocked';
        if (prediction?.hit !== false) complete = false;
      }
    }
    return complete ? 'approved' : 'unavailable';
  } catch {
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}

/** 供服务端单测 / 导出前复用的本地规则 */
export function isLocallyProhibited(text: string): boolean {
  return localBlocked(text);
}
