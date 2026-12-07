import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Text, View } from "@tarojs/components";
import { useCardTaro } from "@tarojs/taro";
import {
  forestAtlas,
  forestBg,
  goldAtlas,
  goldBg,
  roseAtlas,
  roseBg,
  writingAtlas,
  writingBg,
} from "@/lib/card-reel-images";
import "./index.css";

/**
 * 卡面专用素材：按槽位比例裁切背景 + 透明字迹图集（6×5）。
 * 打字节奏对齐落地页：duration = min(11000, 360 + steps * 108)。
 */
const scenes = [
  { name: "绒雪", bg: writingBg, atlas: writingAtlas, snow: true, steps: 50, sceneId: "snow", lookId: "snow-velvet" },
  { name: "雪林", bg: forestBg, atlas: forestAtlas, snow: true, steps: 50, sceneId: "snow", lookId: "snow-wallpaper" },
  { name: "金沙", bg: goldBg, atlas: goldAtlas, snow: false, steps: 47, sceneId: "sand", lookId: "sand-wallpaper" },
  { name: "晴日玫瑰", bg: roseBg, atlas: roseAtlas, snow: false, steps: 47, sceneId: "sand", lookId: "sand-rose" },
] as const;

const LAST_FRAME = 29;
const COLS = 6;
const FACE_PREF_KEY = "writing_face_pref";

function writingDurationMs(steps: number) {
  return Math.min(11000, 360 + steps * 108);
}

export default function IndexPage() {
  const [selected, setSelected] = useState(0);
  const [readyMap, setReadyMap] = useState<Record<string, boolean>>({});
  const taroRef = useRef<{ setStorageSync?: (key: string, data: string) => void } | null>(null);

  useCardTaro((taro) => {
    taroRef.current = taro as { setStorageSync?: (key: string, data: string) => void };
  });

  const markReady = (key: string) => {
    setReadyMap((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const scene = scenes[selected];
  const atlasReady = !!readyMap[scene.atlas];

  useEffect(() => {
    try {
      taroRef.current?.setStorageSync?.(
        FACE_PREF_KEY,
        JSON.stringify({ sceneId: scene.sceneId, lookId: scene.lookId, at: Date.now() }),
      );
    } catch {
      // storage 不可用时忽略，落地页仍有默认场景
    }
  }, [scene.lookId, scene.sceneId]);

  return (
    <View className="widget-root" __lynx_timing_flag="__lynx_timing_actual_fmp">
      <View className="snow-preload">
        {scenes.map((item, index) => (
          <View key={`preload-${item.name}`} className="snow-preload-item">
            <Image
              className="snow-preload-img"
              src={item.bg}
              mode="aspectFill"
              onLoad={() => markReady(item.bg)}
            />
            {/* 当前场景立刻热字迹；其他场景稍后挂载预热 */}
            {index === selected || readyMap[scenes[selected].bg] ? (
              <Image
                className="snow-preload-img"
                src={item.atlas}
                mode="aspectFill"
                onLoad={() => markReady(item.atlas)}
              />
            ) : null}
          </View>
        ))}
      </View>

      <SnowWriting key={scene.name} scene={scene} atlasReady={atlasReady} />

      <View className="snow-tabs">
        {scenes.map((item, index) => (
          <View
            key={item.name}
            className={`snow-tab${index === selected ? " snow-tab-selected" : ""}`}
            onClick={() => setSelected(index)}
          >
            <Text className="snow-tab-label">{item.name}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function SnowWriting({
  scene,
  atlasReady,
}: {
  scene: (typeof scenes)[number];
  atlasReady: boolean;
}) {
  const [started, setStarted] = useState(false);
  const [frame, setFrame] = useState(0);
  const playToken = useRef(0);
  const duration = useMemo(() => writingDurationMs(scene.steps), [scene.steps]);

  useEffect(() => {
    if (!started || !atlasReady) return;
    const token = ++playToken.current;
    const start = Date.now();
    const timer = setInterval(() => {
      if (token !== playToken.current) return;
      const next = Math.min(LAST_FRAME, Math.floor(((Date.now() - start) / duration) * LAST_FRAME));
      setFrame(next);
      if (next >= LAST_FRAME) clearInterval(timer);
    }, 32);
    return () => clearInterval(timer);
  }, [started, atlasReady, duration]);

  const write = () => {
    if (!started) {
      setFrame(0);
      setStarted(true);
      return;
    }
    if (frame >= LAST_FRAME) {
      playToken.current += 1;
      setFrame(0);
      setStarted(false);
    }
  };

  const playing = started && atlasReady;
  const waiting = started && !atlasReady;
  const col = frame % COLS;
  const row = Math.floor(frame / COLS);

  return (
    <View className="snow-scene">
      <Image className="snow-backdrop" src={scene.bg} mode="scaleToFill" />
      <View className={`snow-atlas-stage${playing ? " snow-atlas-stage-visible" : ""}`}>
        <Image
          className="snow-atlas-full"
          src={scene.atlas}
          mode="scaleToFill"
          style={{
            left: playing ? `${-100 * (col * 392 + 4) / 384}%` : "100%",
            top: `${-100 * (row * 508 + 4) / 500}%`,
          }}
        />
      </View>
      {!playing ? <View className="snow-veil" /> : null}
      <View className={`snow-writing${playing ? " snow-writing-active" : ""}`} onClick={write}>
        {playing ? (
          frame >= LAST_FRAME ? (
            <Text className="snow-caption">
              {scene.snow ? "点下方按钮，写下你的句子 ↓" : "点下方按钮，写到沙滩上 ↓"}
            </Text>
          ) : null
        ) : (
          <View className="snow-message">
            <Text className="snow-title">{scene.snow ? "把字写进雪里" : "把字留在海边"}</Text>
            <View className="snow-action">
              <Text className="snow-action-label">
                {waiting
                  ? "正在准备画面…"
                  : scene.snow
                    ? "点一下，看字写进雪里"
                    : "点一下，看字写在沙滩上"}
              </Text>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}
