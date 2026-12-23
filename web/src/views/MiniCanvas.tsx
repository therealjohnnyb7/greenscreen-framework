import { useEffect, useRef, useState } from "react";
import type { Asset } from "../lib/api";
import { FORMATS, type Scene, type Spec } from "../lib/spec";
import { draw } from "../lib/preview";
export function MiniCanvas({ spec, sc, assets }: { spec: Spec; sc: Scene; assets: Map<string, Asset> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [W, H] = FORMATS[spec.format];
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const w = 150,
      scale = w / W;
    c.width = w;
    c.height = Math.round(H * scale);
    draw(c.getContext("2d")!, scale, spec, sc, assets, null, () => setTick((t) => t + 1));
  }, [spec, sc, assets, W, H, tick]);
  return <canvas ref={ref} />;
}
