import { useMemo } from 'react'

export const TEAM_COLORS = [
  '#ff5d8f',
  '#6c63ff',
  '#2ec4b6',
  '#ffc857',
  '#ff8c42',
  '#3a86ff',
  '#9b5de5',
  '#06d6a0',
  '#ef476f',
  '#118ab2',
  '#f4a261',
  '#8ac926',
]

export function teamColor(index: number): string {
  return TEAM_COLORS[index % TEAM_COLORS.length]
}

interface WheelProps {
  teams: string[]
  /** Current rotation in degrees (clockwise). */
  rotation: number
  /** Transition duration in ms; 0 disables the transition. */
  durationMs: number
  highlightIndex?: number | null
  onSpinEnd?: () => void
}

const SIZE = 400
const C = SIZE / 2
const R = 184

function polar(angleDeg: number, radius: number): [number, number] {
  // 0deg = top (12 o'clock), increasing clockwise.
  const a = ((angleDeg - 90) * Math.PI) / 180
  return [C + radius * Math.cos(a), C + radius * Math.sin(a)]
}

function slicePath(start: number, end: number): string {
  const [x1, y1] = polar(start, R)
  const [x2, y2] = polar(end, R)
  const large = end - start > 180 ? 1 : 0
  return `M ${C} ${C} L ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2} Z`
}

function textColor(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum > 0.62 ? '#1b1140' : '#ffffff'
}

export default function Wheel({ teams, rotation, durationMs, highlightIndex, onSpinEnd }: WheelProps) {
  const n = Math.max(teams.length, 1)
  const slice = 360 / n

  const slices = useMemo(() => {
    return teams.map((name, i) => {
      const start = i * slice
      const end = (i + 1) * slice
      const mid = start + slice / 2
      // Place the label along the radius, reading outward.
      let rot = mid - 90
      // Keep text upright on the left half.
      const flip = mid > 180
      if (flip) rot += 180
      const maxChars = n <= 4 ? 16 : n <= 8 ? 13 : 10
      const label = name.length > maxChars ? name.slice(0, maxChars - 1) + '…' : name
      const fontSize = Math.max(11, Math.min(n <= 4 ? 26 : 22, (n <= 4 ? 26 : 22) - label.length * 0.6, slice * 0.9))
      const color = teamColor(i)
      return { name, label, start, end, mid, rot, flip, fontSize, color, path: n === 1 ? '' : slicePath(start, end) }
    })
  }, [teams, slice, n])

  const bulbs = useMemo(() => Array.from({ length: 24 }, (_, i) => polar((i * 360) / 24, R + 8)), [])

  return (
    <div className="wheel-wrap">
      <svg className="wheel-svg" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label="Team wheel">
        <defs>
          <radialGradient id="hubGrad" cx="35%" cy="30%" r="80%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#d9d4ff" />
          </radialGradient>
          <linearGradient id="rimGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffe29a" />
            <stop offset="50%" stopColor="#ffb703" />
            <stop offset="100%" stopColor="#fb8500" />
          </linearGradient>
          <filter id="wheelShadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="8" stdDeviation="10" floodColor="#000" floodOpacity="0.35" />
          </filter>
        </defs>

        {/* Outer rim */}
        <circle cx={C} cy={C} r={R + 14} fill="url(#rimGrad)" filter="url(#wheelShadow)" />
        <circle cx={C} cy={C} r={R + 4} fill="#1b1140" />
        {bulbs.map(([x, y], i) => (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={3.6}
            className="wheel-bulb"
            style={{ animationDelay: `${(i % 2) * 0.5}s` }}
          />
        ))}

        {/* Rotating disc */}
        <g
          className="wheel-rotor"
          style={{
            transform: `rotate(${rotation}deg)`,
            transformOrigin: `${C}px ${C}px`,
            transition: durationMs > 0 ? `transform ${durationMs}ms cubic-bezier(0.12, 0.72, 0.08, 1)` : 'none',
          }}
          onTransitionEnd={(e) => {
            if (e.propertyName === 'transform') onSpinEnd?.()
          }}
        >
          {slices.map((s, i) => (
            <g key={i}>
              {n === 1 ? (
                <circle cx={C} cy={C} r={R} fill={s.color} />
              ) : (
                <path
                  d={s.path}
                  fill={s.color}
                  stroke="#ffffff"
                  strokeOpacity={0.85}
                  strokeWidth={2}
                  opacity={highlightIndex == null || highlightIndex === i ? 1 : 0.55}
                  style={{ transition: 'opacity 400ms' }}
                />
              )}
              <text
                x={s.flip ? C - R * 0.58 : C + R * 0.58}
                y={C}
                fill={textColor(s.color)}
                fontSize={s.fontSize}
                fontWeight={800}
                textAnchor="middle"
                dominantBaseline="central"
                transform={`rotate(${s.rot} ${C} ${C})`}
                style={{ paintOrder: 'stroke', stroke: 'rgba(0,0,0,0.18)', strokeWidth: 2 }}
              >
                {s.label}
              </text>
            </g>
          ))}
        </g>

        {/* Center hub */}
        <circle cx={C} cy={C} r={34} fill="#1b1140" />
        <circle cx={C} cy={C} r={28} fill="url(#hubGrad)" stroke="#ffb703" strokeWidth={3} />
        <text x={C} y={C + 1} textAnchor="middle" dominantBaseline="central" fontSize={22}>
          🎯
        </text>
      </svg>

      {/* Top pointer */}
      <div className="wheel-pointer" aria-hidden="true">
        <svg viewBox="0 0 48 60">
          <path
            d="M4 4 H44 L24 56 Z"
            fill="#ff3b3b"
            stroke="#ffffff"
            strokeWidth={4}
            strokeLinejoin="round"
          />
          <circle cx="24" cy="14" r="5" fill="#ffffff" />
        </svg>
      </div>
    </div>
  )
}

/**
 * Compute the next absolute rotation so the wheel spins forward by
 * `turns` full rotations and stops with the middle of slice `index` under the top pointer.
 */
export function nextRotation(current: number, index: number, count: number, turns: number): number {
  const slice = 360 / count
  const center = index * slice + slice / 2
  // Small random offset within the middle 50% of the slice so it doesn't always stop dead center.
  const jitter = (Math.random() - 0.5) * slice * 0.5
  const targetMod = (((360 - center - jitter) % 360) + 360) % 360
  const currentMod = ((current % 360) + 360) % 360
  const delta = (targetMod - currentMod + 360) % 360
  return current + turns * 360 + delta
}
