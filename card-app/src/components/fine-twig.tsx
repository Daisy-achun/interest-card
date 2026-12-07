import { forwardRef, useImperativeHandle, useState } from 'react';
import { Image } from '@tarojs/components';
import twigImage from '@/assets/fine-twig.png';

export type TwigPoint = { x: number; y: number };

export interface FineTwigHandle {
  move: (point: TwigPoint | null) => void;
}

// This component alone updates as the finger moves; terrain and editor controls
// keep their independent rendering schedules.
export const FineTwig = forwardRef<FineTwigHandle>(function FineTwig(_props, ref) {
  const [point, setPoint] = useState<TwigPoint | null>(null);
  useImperativeHandle(ref, () => ({ move: setPoint }), []);

  return (
    <Image
      aria-hidden
      className="fine-twig-overlay"
      mode="scaleToFill"
      src={twigImage}
      style={{
        opacity: point ? 1 : 0,
        transform: `translate(${point ? point.x - 1 : 0}px, ${point?.y ?? 0}px) rotate(38deg)`,
      }}
    />
  );
});
