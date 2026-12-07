/**
 * 场景音频（来自交接包 preview/sound.js 的行为语义，用 InnerAudioContext 实现）。
 * - 环境音：每场景一段循环 mp3（服务端下发 URL）；
 * - 书写音：短沙沙声（书写期间循环，停笔淡出用 stop 代替——端上无增益渐变）；
 * - 静音开关、场景切换（stop 旧的再播新的）、后台进入前台保持静音状态。
 */
import Taro from '@tarojs/taro';

interface AudioContextLike {
  play(): void;
  pause(): void;
  stop(): void;
  destroy(): void;
  loop: boolean;
  volume: number;
  src: string;
  obeyMuteSwitch?: boolean;
  onError?(error: unknown): void;
}

function createAudio(): Taro.InnerAudioContext | null {
  try {
    const audio = Taro.createInnerAudioContext();
    audio.obeyMuteSwitch = false;
    return audio;
  } catch (error) {
    console.warn('[sound] createInnerAudioContext unavailable', error);
    return null;
  }
}

export interface WritingSoundUrls {
  snow: string;
  sand: string;
  rain: string;
  write: string;
  writeByScene?: Partial<Record<'snow' | 'sand' | 'rain', string>>;
}

export function createWritingSound(urls: WritingSoundUrls) {
  let ambient: Taro.InnerAudioContext | null = null;
  let scrape: Taro.InnerAudioContext | null = null;
  let selected: 'snow' | 'sand' | 'rain' = 'snow';
  let muted = false;
  let started = false;
  let rubbing = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let level = 0;

  const stopScrape = () => {
    clearTimeout(idleTimer);
    level = 0;
    rubbing = false;
    scrape?.pause();
  };

  const ensureAmbient = () => {
    if (!ambient) {
      ambient = createAudio();
      if (ambient) {
        ambient.loop = true;
        ambient.volume = 0.24;
        ambient.onError((error) => {
          console.warn('[sound] ambient error', (ambient as AudioContextLike | null)?.src, error);
        });
      }
    }
    return ambient;
  };

  const ensureScrape = () => {
    if (!scrape) {
      scrape = createAudio();
      if (scrape) {
        scrape.loop = true;
        scrape.volume = 0;
        scrape.onError((error) => {
          console.warn('[sound] scrape error', (scrape as AudioContextLike | null)?.src, error);
        });
      }
    }
    return scrape;
  };

  return {
    scene(id: string) {
      if (id !== 'snow' && id !== 'sand' && id !== 'rain') return;
      if (selected !== id) {
        stopScrape();
      }
      selected = id;
      if (!started || muted) return;
      const url = urls[id as 'snow' | 'sand' | 'rain'];
      const audio = ensureAmbient();
      if (!audio || !url) return;
      if (audio.src !== url) {
        audio.stop();
        audio.src = url;
        audio.play();
      }
    },
    enable(active: boolean) {
      started = true;
      if (active) {
        muted = false;
        const url = urls[selected];
        const audio = ensureAmbient();
        if (audio && url) {
          if (audio.src !== url) {
            audio.stop();
            audio.src = url;
          }
          audio.play();
        }
      } else {
        muted = true;
        ambient?.pause();
        stopScrape();
      }
    },
    rub(speed = 0.2) {
      if (muted || !started) return;
      const audio = ensureScrape();
      const url = urls.writeByScene?.[selected] || urls.write;
      if (!audio || !url) return;
      if (audio.src !== url) audio.src = url;
      clearTimeout(idleTimer);
      const target = speed > 0 ? (selected === 'rain' ? 0.18 : 0.24) + speed * 0.42 : 0;
      level = level ? level * 0.55 + target * 0.45 : target;
      audio.volume = level / 3;
      idleTimer = setTimeout(() => {
        level = 0;
        audio.volume = 0;
      }, 110);
      if (!rubbing) {
        rubbing = true;
        audio.play();
      }
    },
    stop() {
      stopScrape();
    },
    dispose() {
      stopScrape();
      ambient?.destroy();
      scrape?.destroy();
      ambient = null;
      scrape = null;
    },
  };
}

export type WritingSound = ReturnType<typeof createWritingSound>;
