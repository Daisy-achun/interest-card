import 'reflect-metadata'
import { Controller, Get, Module, Query } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { NestExpressApplication } from '@nestjs/platform-express'
import { resolve } from 'node:path'

@Controller('api')
class WritingController {
  @Get('writing/strokes')
  getWritingStrokes(@Query('text') text: unknown) {
    if (typeof text !== 'string') return {}
    const unique = new Set(Array.from(text).slice(0,64).filter(character => /^\p{Script=Han}$/u.test(character)))
    const result: Record<string, number[][][]> = {}
    for (const character of unique) {
      try {
        const data = require(`hanzi-writer-data/${character}.json`) as {medians: number[][][]}
        result[character] = data.medians
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error
      }
    }
    return result
  }

  @Get('dy_card/data')
  getCardData() {
    return { scenes: [
      {
        id: 'snow', name: '雪地', hint: '在松软的雪上写几个字', grain: 1729,
        looks: [
          { id: 'snow-velvet', name: '绒雪' },
          { id: 'snow-wallpaper', name: '雪林' },
          { id: 'snow-moon', name: '暮雪木屋' },
          { id: 'snow-yard', name: '晴日庭院', snowLine: .25, sunSide: 1 },
          { id: 'snow-hill', name: '落日雪坡', snowLine: .29, sunSide: 1 },
          { id: 'snow-morning', name: '树影雪地', snowLine: .23, sunSide: -1 },
        ],
      },
      {
        id: 'sand', name: '沙滩', hint: '在潮湿的沙上划一道痕', grain: 3083,
        looks: [
          { id: 'sand-wallpaper', name: '金沙' },
          { id: 'sand-pink', name: '粉贝晨潮' },
          { id: 'sand-fire', name: '傍晚烟火', snowLine: .44, sunSide: 1 },
          { id: 'sand-sunset-front', name: '海边日落', snowLine: .42, sunSide: 1 },
          { id: 'sand-sunset-sparks', name: '落日烟火', snowLine: .48, sunSide: 1 },
          { id: 'sand-gold-tide', name: '金色落潮', snowLine: .50, sunSide: 1 },
          { id: 'sand-rose', name: '晴日玫瑰', snowLine: .36, sunSide: 1 },
        ],
      },
      {
        id: 'rain', name: '雨天车窗', hint: '擦开车窗水雾，写下你的字', grain: 9151,
        looks: [
          { id: 'rain-wallpaper', name: '雨夜街灯' },
          { id: 'rain-neon', name: '霓虹小巷' },
          { id: 'rain-amber', name: '雨中咖啡馆' },
        ],
      },
    ] }
  }
}

@Module({ controllers: [WritingController] })
class WritingModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(WritingModule)
  // 平台接入点：若后续增加账号与云端作品，先核对抖音真实身份和授权契约。
  app.useStaticAssets(resolve(__dirname, '../../dist-demo'))
  await app.listen(Number(process.env.PORT || 10086), '127.0.0.1')
}

void bootstrap()
