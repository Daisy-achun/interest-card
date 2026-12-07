import { Network } from '@/network';
import type { TextStroke } from './works';

type CheckResult = { status?: string };

/**
 * 与服务端 text-moderation 同步的本地快拦。
 * 输入时即拦截；最终以 /api/writing/check（含平台审核）为准。
 */
const LOCAL_BLOCK =
  /办理假证|假钞|假币|出售公民个人信息|出售身份证|贩卖人口|拐卖|代开发票|偷税漏税|走私|出售枪支|买卖枪支|制枪|炸药|雷管|炸弹制作|爆炸物|贩卖毒品|购买毒品|冰毒|海洛因|摇头丸|大麻烟|制毒|吸毒|约炮|约爱|一夜情|开房|约睡|约啪|援交|包养|色情|裸聊|裸照|色情服务|卖淫|嫖娼|性爱视频|成人影片|黄色网站|激情视频|网络赌博|线上赌博|赌球|赌马|六合彩|时时彩|赌场开户|博彩平台|杀人教程|如何杀人|虐杀|碎尸|自杀方法|自杀教程|割腕教程|来酒店|酒店见|酒店房间|宾馆见|宾馆房间|酒店\d{2,}|宾馆\d{2,}|今晚来|过来找我|出来约|约我出来|约你出来|私聊我|加我聊聊|线下约|加微信|加vx|加v信|薇信|微信号|加qq|扣扣|qq号|vx号|加我好友|联系电话|手机号|电话号|微信\d{5,}|(?:qq|vx|微信)\s*[:：]?\s*\d{5,}|(?:来|去|约).{0,4}(?:酒店|宾馆).{0,6}\d{3,}|刷单兼职|日赚万元|稳赚不赔|免费领取现金|投资返利|内幕消息荐股|点击链接领取|扫码加群领红包|代练充值|盗号|买卖账号|去死吧|全家死|尼玛死|傻逼玩意|脑残狗|贱人去死/iu;

export const SENSITIVE_INPUT_HINT = '含敏感内容，请修改后再写';
export const IMAGE_RISK_HINT = '图片存在风险，请重新上传';
export const IMAGE_CHECK_PENDING_HINT = '图片安全检测暂未完成，请重试';

export function textsFromStrokes(strokes: { tool: string; text?: string }[]): string[] {
  return strokes
    .filter((stroke): stroke is TextStroke => stroke.tool === 'text' && typeof stroke.text === 'string')
    .map((stroke) => stroke.text.trim())
    .filter(Boolean);
}

export function isLocallyBlockedText(text: string): boolean {
  const compact = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
  const plain = compact.replace(/\p{P}/gu, '');
  return LOCAL_BLOCK.test(compact) || LOCAL_BLOCK.test(plain);
}

/** 写入画布前 / 导出前：逐句请求平台审核；本地命中直接拦截。 */
export async function ensureTextsExportable(texts: string[]): Promise<'approved' | 'blocked' | 'unavailable'> {
  const unique = [...new Set(texts.map((text) => text.trim()).filter(Boolean))];
  if (!unique.length) return 'approved';
  for (const text of unique) {
    if (isLocallyBlockedText(text)) return 'blocked';
    try {
      const response = await Network.request<CheckResult>({
        url: '/api/writing/check',
        method: 'POST',
        data: { text },
      });
      const result = (response && typeof response === 'object' && 'data' in response
        ? response.data
        : response) as CheckResult | undefined;
      if (result?.status === 'blocked') return 'blocked';
      if (result?.status !== 'approved') return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  return 'approved';
}

function unwrapCheckResult(raw: unknown): CheckResult | undefined {
  let current: unknown = raw;
  for (let depth = 0; depth < 3; depth++) {
    if (!current || typeof current !== 'object') return undefined;
    const record = current as Record<string, unknown>;
    if (typeof record.status === 'string') return { status: record.status };
    if ('data' in record) {
      current = record.data;
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** 「我的图片」上传前置：平台 censorImage；未通过则不得展示。 */
export async function ensureImageUploadable(imageData: string): Promise<'approved' | 'blocked' | 'unavailable' | 'invalid'> {
  const trimmed = imageData.trim();
  if (!trimmed) return 'invalid';
  try {
    const response = await Network.request<CheckResult>({
      url: '/api/writing/check-image',
      method: 'POST',
      data: { imageData: trimmed },
    });
    const result = unwrapCheckResult(response);
    if (result?.status === 'blocked') return 'blocked';
    if (result?.status === 'invalid') return 'invalid';
    if (result?.status !== 'approved') return 'unavailable';
    return 'approved';
  } catch {
    return 'unavailable';
  }
}
