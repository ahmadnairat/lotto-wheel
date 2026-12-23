import { useMemo, type CSSProperties } from 'react'

export default function Confetti({ colors, count = 60 }: { colors: string[]; count?: number }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.6,
        duration: 2.2 + Math.random() * 1.8,
        color: colors.length ? colors[i % colors.length] : '#f5c33b',
        rotate: Math.random() * 360,
        size: 6 + Math.random() * 8,
        drift: (Math.random() - 0.5) * 120,
      })),
    [colors, count],
  )
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <span
          key={i}
          style={
            {
              left: `${p.left}%`,
              width: p.size,
              height: p.size * 0.45,
              background: p.color,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.duration}s`,
              transform: `rotate(${p.rotate}deg)`,
              ['--drift' as string]: `${p.drift}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  )
}
