export const buildPreviewMessage = (feed, conversationId) => {
if (!feed || typeof feed !== 'object' || Array.isArray(feed) ||
    !/^conv_[A-Za-z0-9-]+(?:_ext)?$/u.test(conversationId)) {
  throw new Error('Feed configuration and runtime ConversationId are required');
}

const asOptionalObject = value =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const asObject = value => asOptionalObject(value) ?? {};

// Match hmi_fe's nullish object precedence, including an explicitly empty object.
const firstObject = values => values.map(asOptionalObject).find(Boolean) || {};

const normalizeAppId = value => {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') return '';
  const appId = String(value).trim();
  return appId.startsWith('tt') ? appId : `tt${appId}`;
};

const normalizeHexColor = value => {
  const raw = String(value ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw
      .split('')
      .map(char => char + char)
      .join('')}`.toUpperCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw}`.toUpperCase();
  if (/^[0-9a-f]{8}$/i.test(raw)) return `#${raw.slice(0, 6)}`.toUpperCase();
  return '#2F3340';
};

const primaryColor = normalizeHexColor(feed.PrimaryColor);
const channels = [1, 3, 5].map(offset => Number.parseInt(primaryColor.slice(offset, offset + 2), 16));
// Match hmi_fe's GetImageMainColor mainLightness semantics: rounded HSL lightness.
const mainLightness = Math.round(
  ((Math.max(...channels) + Math.min(...channels)) / (2 * 255)) * 100,
);
const shouldUseDarkToken = mainLightness < 50;

const style = {
  actionButton: { color: '#161823FF', bg_color: '#FFFFFFFF' },
  dislikeButton: shouldUseDarkToken
    ? { color: '#FFFFFF99', bg_color: '#FFFFFF14' }
    : { color: '#161823BF', bg_color: '#1618230D' },
  slideColor: shouldUseDarkToken ? 'light' : 'dark',
  titleColor: shouldUseDarkToken ? '#FFFFFF' : '#161823',
};

const meta = firstObject([feed.meta, feed.Meta]);
const associatedInfo = firstObject([
  meta.associated_info,
  meta.associatedInfo,
  feed.associated_info,
  feed.associatedInfo,
  feed.AssociatedInfo,
]);
const explicitMaAppIds = associatedInfo.ma_appids ?? associatedInfo.maAppIds;
const maAppIds = Array.isArray(explicitMaAppIds)
  ? explicitMaAppIds.map(normalizeAppId).filter(Boolean)
  : [normalizeAppId(feed.AppID ?? feed.appId)].filter(Boolean);
const cardAppId = normalizeAppId(
  meta.appid ??
    meta.appId ??
    feed.appid ??
    feed.CardAppID ??
    feed.cardAppId ??
    feed.CardId ??
    feed.cardId,
);
const appId = String(feed.AppID ?? feed.appId ?? '').trim();
const normalizedAppId = normalizeAppId(appId);

const external = conversationId.endsWith('_ext');
const openCardHost = external ? 'code.aihub.douyin.com' : 'douyin-ai-coding.bytedance.net';
const widgetUrl = new URL(
  `https://${openCardHost}/api/apps/open_ai_coding_chat_server/aio_fe/${encodeURIComponent(
    conversationId,
  )}/card_preview/`,
);
if (cardAppId) widgetUrl.searchParams.set('card_appid', cardAppId);
widgetUrl.searchParams.set('ma_appids', JSON.stringify([...new Set(maAppIds)]));
widgetUrl.searchParams.set('from', 'feed');

const existingNative = asObject(feed.native_config);
const existingAction = asObject(existingNative.action_button);
const existingDislike = asObject(existingNative.dislike_button);
const existingWidget = asObject(existingNative.widget);
const fallbackTitle =
  asObject(asObject(feed.DataContent).AtmosphereInfo).Title ||
  `${feed.RecommendReasonPrefix ?? ''}${feed.RecommendReasonSuffix ?? ''}` ||
  feed.PlanName ||
  '标题文案';
const existingTitle = asObject(existingNative.title);
const hasExistingTitle = Boolean(existingNative.title);
const hasExistingBackground = Boolean(existingNative.background);
const backgroundMusicUrl = ['BgMusicUrl', 'bgMusicUrl', 'bg_music_url', 'BgMusicURL']
  .map(key => feed[key])
  .find(value => typeof value === 'string' && /^https?:\/\//.test(value.trim()))
  ?.trim();
const background = hasExistingBackground
  ? asObject(existingNative.background)
  : feed.CardBackgroundUrl
    ? {
        type: 'image',
        bg_picture_url: feed.CardBackgroundUrl,
        ...(backgroundMusicUrl ? { bg_music_url: backgroundMusicUrl } : {}),
      }
    : {
        type: 'color',
        bg_color: { top_color: '#eef3fb', base_color: '#dfe6f1', bottom_color: '#cdd5e3' },
      };

const serverData = {
  card_type: 1,
  card_id: feed.CardId ?? '',
  card_list: [{ mp_id: normalizedAppId, app_name: feed.AppName || 'AI 自定义卡' }],
  cal_bg_info: {
    main_color: primaryColor,
    main_lightness: String(mainLightness),
    primary_color: primaryColor,
    style_color: primaryColor,
  },
  template_type: 6,
};

const nativeConfig = {
  ...existingNative,
  template_type: 6,
  title: {
    ...(hasExistingTitle ? existingTitle : { text: fallbackTitle, size: 24 }),
    color: style.titleColor,
  },
  background,
  action_button: {
    ...existingAction,
    text: existingAction.text || feed.Button || '查看详情',
    color: style.actionButton.color,
    bg_color: style.actionButton.bg_color,
    schema: existingAction.schema || '',
  },
  dislike_button: {
    ...existingDislike,
    text: existingDislike.text || '不感兴趣',
    color: style.dislikeButton.color,
    bg_color: style.dislikeButton.bg_color,
  },
  widget: { ...existingWidget, dynamic_url: widgetUrl.toString() },
};

const previewData = {
  AppId: appId,
  CardEnum: 'dynamic_content_card',
  CardId: feed.CardId ?? '',
  ConfigId: feed.ConfigId ?? '',
  FeedCardTemplateV2: {
    TemplateType: 6,
    is_lynx_template: false,
    server_data: JSON.stringify(serverData),
    lynx_config: {
      background: { type: background.type || 'color', need_show: true },
      action_button: {
        need_show: false,
        schema: nativeConfig.action_button.schema,
        color: style.actionButton.color,
        bg_color: style.actionButton.bg_color,
        text: nativeConfig.action_button.text,
      },
      dislike_button: style.dislikeButton,
      dynamic_url: '',
      margin_top: 0,
      slide_color: existingNative.slide_color || style.slideColor,
    },
    native_config: nativeConfig,
    trans_info: JSON.stringify({ card_id: feed.CardId ?? '', app_id: appId }),
  },
  Path: feed.Path ?? '',
};

return {
    type: 'FEED_CARD_PREVIEW:UPDATE_DATA',
    payload: { ...previewData, previewData },
  };
};
