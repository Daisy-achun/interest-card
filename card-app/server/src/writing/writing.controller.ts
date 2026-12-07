import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { WritingService } from './writing.service';

/**
 * 笔顺查询接口（来自交接包 server/src/writing.controller.ts，保留输入校验与缺字兜底）。
 * GET /api/writing/strokes?text=xxx → { "你": [[[x,y],...],...], ... }
 */
@Controller('api')
export class WritingController {
  constructor(private readonly writingService: WritingService) {}

  @Get('writing/strokes')
  async getWritingStrokes(@Query('text') text: unknown): Promise<Record<string, number[][][]>> {
    return this.writingService.getStrokeData(text);
  }

  @Post('writing/check')
  @HttpCode(200)
  async checkWriting(
    @Body('text') text: unknown,
    @Headers('x-dy-delegatetoken') delegateToken?: string,
    @Headers('x-tt-logid') logid?: string,
  ) {
    return this.writingService.checkWriting(text, { delegateToken, logid });
  }

  @Post('writing/check-image')
  @HttpCode(200)
  async checkImage(
    @Body('imageData') imageData: unknown,
    @Headers('x-dy-delegatetoken') delegateToken?: string,
    @Headers('x-tt-logid') logid?: string,
  ) {
    return this.writingService.checkImage(imageData, { delegateToken, logid });
  }
}
