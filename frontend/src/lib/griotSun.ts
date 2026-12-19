/**
 * OpenGriot's "sun": a glowing gold sphere with scan lines, faint veins around
 * it, thin rings with tick marks and orange markers pointing inward.
 * Drawn on a transparent 2D canvas so it sits on a light or a dark page.
 */

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

type Vein = { pts: Array<[number, number]>; w: number };

let veins: Vein[] | null = null;

/** Branching lines between the sphere and the rings, in units of the sphere radius. */
function makeVeins(): Vein[] {
  const out: Vein[] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) {
    let a = rnd() * Math.PI * 2;
    let r = 0.85 + rnd() * 0.2;
    const pts: Array<[number, number]> = [[a, r]];
    const steps = 4 + Math.floor(rnd() * 6);
    for (let s = 0; s < steps; s++) {
      a += (rnd() - 0.5) * 0.22;
      r += 0.08 + rnd() * 0.12;
      pts.push([a, r]);
    }
    out.push({ pts, w: 0.6 + rnd() * 0.9 });
  }
  return out;
}

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function drawSun(
  g: CanvasRenderingContext2D,
  size: number,
  tMs: number,
  phase: Phase,
  level: number,
  accent: string,
  ink: string,
): void {
  veins ??= makeVeins();
  const t = tMs / 1000;
  const c = size / 2;
  const active = phase !== 'idle';
  const breathe = phase === 'thinking' ? 0.04 * Math.sin(t * 5) : 0.015 * Math.sin(t * 1.3);
  const R = size * 0.14 * (1 + breathe + level * 0.12);

  g.save();
  g.translate(c, c);

  // glow
  const glow = g.createRadialGradient(0, 0, R * 0.3, 0, 0, R * 2.4);
  glow.addColorStop(0, rgba(accent, active ? 0.55 : 0.4));
  glow.addColorStop(0.45, rgba(accent, active ? 0.18 : 0.12));
  glow.addColorStop(1, rgba(accent, 0));
  g.fillStyle = glow;
  g.beginPath();
  g.arc(0, 0, R * 2.4, 0, Math.PI * 2);
  g.fill();

  // veins, turning slowly
  g.save();
  g.rotate(t * (phase === 'thinking' ? 0.25 : 0.03));
  g.lineCap = 'round';
  for (const v of veins) {
    g.strokeStyle = rgba(accent, (active ? 0.26 : 0.16) + level * 0.3);
    g.lineWidth = v.w * (size / 800);
    g.beginPath();
    v.pts.forEach(([a, r], i) => {
      const x = Math.cos(a) * r * R;
      const y = Math.sin(a) * r * R;
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    });
    g.stroke();
  }
  g.restore();

  // the sphere
  const body = g.createRadialGradient(-R * 0.15, -R * 0.2, R * 0.05, 0, 0, R);
  body.addColorStop(0, '#fff6d0');
  body.addColorStop(0.35, '#ffd257');
  body.addColorStop(0.75, accent);
  body.addColorStop(0.92, rgba(accent, 0.55));
  body.addColorStop(1, rgba(accent, 0));
  g.fillStyle = body;
  g.beginPath();
  g.arc(0, 0, R, 0, Math.PI * 2);
  g.fill();

  // scan lines and data specks inside the sphere
  g.save();
  g.beginPath();
  g.arc(0, 0, R, 0, Math.PI * 2);
  g.clip();
  const step = Math.max(2.5, size / 170);
  const off = (t * (phase === 'speaking' ? 22 : 6)) % step;
  g.fillStyle = 'rgba(120,60,0,0.16)';
  for (let y = -R + off; y < R; y += step) g.fillRect(-R, y, R * 2, step * 0.38);
  g.fillStyle = 'rgba(255,250,225,0.5)';
  for (let i = 0; i < 70; i++) {
    const x = ((i * 37) % 100) / 100 * 2 * R - R;
    const y = ((i * 61 + Math.floor(t * 8) * 7) % 100) / 100 * 2 * R - R;
    g.fillRect(x, y, step * 0.9, step * 0.3);
  }
  g.restore();

  // rings with tick marks
  const ringA = R * 2.5;
  const ringB = R * 2.75;
  const ringC = R * 3.0;
  g.strokeStyle = rgba(ink, 0.32);
  g.lineWidth = Math.max(1, size / 600);
  g.beginPath();
  g.arc(0, 0, ringA, 0, Math.PI * 2);
  g.stroke();
  g.save();
  g.rotate(-t * 0.05);
  g.strokeStyle = rgba(ink, 0.22);
  g.beginPath();
  g.arc(0, 0, ringC, 0.2, Math.PI * 0.85);
  g.stroke();
  g.beginPath();
  g.arc(0, 0, ringC, Math.PI + 0.3, Math.PI * 1.7);
  g.stroke();
  g.restore();
  g.save();
  g.rotate(t * 0.04);
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2;
    const long = i % 10 === 0;
    g.strokeStyle = rgba(ink, long ? 0.45 : 0.2);
    g.beginPath();
    g.moveTo(Math.cos(a) * ringB, Math.sin(a) * ringB);
    g.lineTo(Math.cos(a) * (ringB + (long ? R * 0.14 : R * 0.06)), Math.sin(a) * (ringB + (long ? R * 0.14 : R * 0.06)));
    g.stroke();
  }
  // small data dots on the outer ring
  g.fillStyle = rgba(ink, 0.45);
  for (let i = 0; i < 9; i++) {
    const a = i * 0.7 + 0.4;
    g.beginPath();
    g.arc(Math.cos(a) * ringC, Math.sin(a) * ringC, size / 400, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();

  // orange markers pointing inward; they close in while listening, spin while thinking
  const spin = phase === 'thinking' ? t * 1.6 : t * 0.02;
  const pull = phase === 'listening' ? R * (0.15 + level * 0.25) : phase === 'speaking' ? R * level * 0.2 : 0;
  const mr = ringA - R * 0.12 - pull;
  const ms = R * 0.13;
  g.fillStyle = rgba('#ff8a1e', active ? 0.95 : 0.7);
  for (let i = 0; i < 8; i++) {
    const a = spin + (i / 8) * Math.PI * 2;
    g.save();
    g.rotate(a);
    g.beginPath();
    g.moveTo(mr - ms, 0);
    g.lineTo(mr + ms * 0.4, -ms * 0.55);
    g.lineTo(mr + ms * 0.4, ms * 0.55);
    g.closePath();
    g.fill();
    g.restore();
  }

  // side nodes linked to the ring
  g.strokeStyle = rgba(ink, 0.3);
  for (const s of [-1, 1]) {
    const x = s * R * 3.2;
    g.beginPath();
    g.arc(x, 0, R * 0.18, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.arc(x, 0, R * 0.07, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.moveTo(x - s * R * 0.18, 0);
    g.lineTo(s * ringC, 0);
    g.stroke();
  }
  g.restore();
}
