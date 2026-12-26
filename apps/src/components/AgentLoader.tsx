/**
 * 连续曲线形态加载器（遵循 Kubai 031 Agent Loaders 规范）：
 * 同一条闭合玫瑰曲线随阶段平滑形变（thinking 3 瓣 / working 5 瓣 / waiting 4 瓣），
 * 弧长等距重采样 + 520ms 缓出插值 + 不透明背景混色，避免圆帽叠加发黑。
 */
import { useEffect, useRef } from "react";

export type AgentLoaderState = "thinking" | "working" | "waiting";

type StateSpec = {
  k: number;
  speed: number; // 64 单位画布内的每秒弧长速度
  spin: number; // 每秒自转弧度
  trail: number; // 拖尾占整条曲线比例
  guide: number; // 轨线强度系数
};

const SPECS: Record<AgentLoaderState, StateSpec> = {
  thinking: { k: 3, speed: 60, spin: 0, trail: 0.28, guide: 1.0 },
  working: { k: 5, speed: 96, spin: 0.9, trail: 0.22, guide: 1.0 },
  waiting: { k: 2, speed: 26, spin: 0, trail: 0.42, guide: 0.6 },
};

const SAMPLES = 240;
const MORPH_MS = 520;
const BASE_RADIUS = 25;
const GUIDE_WIDTH = 3.3;
const HEAD_WIDTH = 6.0;

type Pt = [number, number];

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function mixRgb(bg: [number, number, number], fg: [number, number, number], t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(bg[0] + (fg[0] - bg[0]) * c);
  const g = Math.round(bg[1] + (fg[1] - bg[1]) * c);
  const b = Math.round(bg[2] + (fg[2] - bg[2]) * c);
  return `rgb(${r} ${g} ${b})`;
}

/** 生成按弧长等距采样的闭合玫瑰曲线 r = R cos(kθ)。 */
function sampleRose(k: number): { pts: Pt[]; length: number } {
  const rawN = 720;
  const maxTheta = k % 2 === 1 ? Math.PI : Math.PI * 2;
  const raw: Pt[] = [];
  const cum: number[] = [0];
  let total = 0;

  for (let i = 0; i <= rawN; i++) {
    const theta = (i / rawN) * maxTheta;
    const r = BASE_RADIUS * Math.cos(k * theta);
    const x = r * Math.cos(theta);
    const y = r * Math.sin(theta);
    raw.push([x, y]);
    if (i > 0) {
      total += Math.hypot(x - raw[i - 1]![0], y - raw[i - 1]![1]);
      cum.push(total);
    }
  }

  const pts: Pt[] = [];
  let cursor = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const target = (i / SAMPLES) * total;
    while (cursor < cum.length - 2 && cum[cursor + 1]! < target) cursor++;
    const segLen = Math.max(1e-6, cum[cursor + 1]! - cum[cursor]!);
    const ratio = (target - cum[cursor]!) / segLen;
    const a = raw[cursor]!;
    const b = raw[cursor + 1]!;
    pts.push([a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio]);
  }
  return { pts, length: total };
}

const CURVES: Record<AgentLoaderState, { pts: Pt[]; length: number }> = {
  thinking: sampleRose(SPECS.thinking.k),
  working: sampleRose(SPECS.working.k),
  waiting: sampleRose(SPECS.waiting.k),
};

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

export function AgentLoader({
  state,
  size = 24,
  surface = "#ffffff",
  ink = "#a3292a",
  className = "",
}: {
  state: AgentLoaderState;
  size?: number;
  surface?: string;
  ink?: string;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const targetRef = useRef<AgentLoaderState>(state);

  const animRef = useRef<{
    fromPts: Pt[];
    toPts: Pt[];
    curPts: Pt[];
    morphStart: number;
    morphing: boolean;
    head: number;
    angle: number;
    speed: number;
    spin: number;
    trail: number;
    guide: number;
    curveLen: number;
    lastTime: number;
  }>({
    fromPts: CURVES[state].pts.map((p) => [p[0], p[1]]),
    toPts: CURVES[state].pts,
    curPts: CURVES[state].pts.map((p) => [p[0], p[1]]),
    morphStart: 0,
    morphing: false,
    head: 0,
    angle: -Math.PI / 2,
    speed: SPECS[state].speed,
    spin: SPECS[state].spin,
    trail: SPECS[state].trail,
    guide: SPECS[state].guide,
    curveLen: CURVES[state].length,
    lastTime: 0,
  });

  useEffect(() => {
    if (targetRef.current === state) return;
    targetRef.current = state;
    const anim = animRef.current;
    anim.fromPts = anim.curPts.map((p) => [p[0], p[1]]);
    anim.toPts = CURVES[state].pts;
    anim.morphStart = performance.now();
    anim.morphing = true;
  }, [state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.max(2, window.devicePixelRatio || 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);

    const bgRgb = parseHex(surface);
    const fgRgb = parseHex(ink);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const draw = (pts: Pt[], angle: number, headIdx: number, trailShare: number, guideStrength: number, staticMode: boolean) => {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      const scale = size / 64;
      ctx.translate(size / 2, size / 2);
      ctx.scale(scale, scale);
      ctx.rotate(angle);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // 底层完整轨线（不透明混色，避免交叉重叠处变深）。
      ctx.beginPath();
      for (let i = 0; i < SAMPLES; i++) {
        const [x, y] = pts[i]!;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.lineWidth = GUIDE_WIDTH;
      ctx.strokeStyle = mixRgb(bgRgb, fgRgb, 0.16 * guideStrength);
      ctx.stroke();

      // 头部拖尾光弧：减弱动效下静止停靠。
      const steps = Math.max(8, Math.round(SAMPLES * trailShare));
      const baseIndex = staticMode ? 0 : headIdx;
      for (let i = 0; i < steps; i++) {
        const s = i / steps;
        const idxA = (baseIndex - steps + i + SAMPLES * 4) % SAMPLES;
        const idxB = (idxA + 1) % SAMPLES;
        const a = pts[idxA]!;
        const b = pts[idxB]!;
        const tone = 0.16 * guideStrength + (1 - 0.16 * guideStrength) * Math.pow(s, 1.6);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.lineWidth = GUIDE_WIDTH + (HEAD_WIDTH - GUIDE_WIDTH) * Math.pow(s, 1.1);
        ctx.strokeStyle = mixRgb(bgRgb, fgRgb, tone);
        ctx.stroke();
      }
      ctx.restore();
    };

    if (reduced) {
      const target = CURVES[targetRef.current];
      const spec = SPECS[targetRef.current];
      draw(target.pts, -Math.PI / 2, 0, spec.trail, spec.guide, true);
      return;
    }

    let rafId = 0;
    const anim = animRef.current;
    anim.lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - anim.lastTime) / 1000));
      anim.lastTime = now;

      const targetState = targetRef.current;
      const spec = SPECS[targetState];
      const follow = Math.min(1, dt * 7);
      anim.speed += (spec.speed - anim.speed) * follow;
      anim.spin += (spec.spin - anim.spin) * follow;
      anim.trail += (spec.trail - anim.trail) * follow;
      anim.guide += (spec.guide - anim.guide) * follow;
      anim.curveLen += (CURVES[targetState].length - anim.curveLen) * follow;

      if (anim.morphing) {
        const t = Math.min(1, (now - anim.morphStart) / MORPH_MS);
        const e = easeOutCubic(t);
        for (let i = 0; i < SAMPLES; i++) {
          const a = anim.fromPts[i]!;
          const b = anim.toPts[i]!;
          anim.curPts[i]![0] = a[0] + (b[0] - a[0]) * e;
          anim.curPts[i]![1] = a[1] + (b[1] - a[1]) * e;
        }
        if (t >= 1) anim.morphing = false;
      }

      anim.head = (anim.head + (anim.speed * dt / Math.max(40, anim.curveLen)) * SAMPLES) % SAMPLES;
      anim.angle += anim.spin * dt;

      draw(anim.curPts, anim.angle, Math.floor(anim.head), anim.trail, anim.guide, false);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [size, surface, ink, state]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`shrink-0 translate-y-[0.5px] ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
