import { createMicroappClient } from '@open-dy/vibecoding-sdk-taro/runtime'

const MICROAPP_PLATFORM_CHANNEL = 'ext'

/**
 * 兴趣卡落地页网络入口。业务代码统一从 `@/network` 导入 Network。
 * 平台请求适配由 SDK Runtime 提供。
 */
const networkOptions = {
  platformChannel: MICROAPP_PLATFORM_CHANNEL,
  previewUploadEnvType: 'development',
} as const

const client = createMicroappClient(networkOptions)


export const Network = client
