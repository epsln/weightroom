import type { ColorValue } from 'react-native'
import Svg, { Circle, Path, Rect } from 'react-native-svg'

type P = { color: ColorValue; size?: number }

const base = (color: ColorValue) => ({ stroke: color, strokeWidth: 2, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const })

export function TodayIcon({ color, size = 24 }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {/* Dumbbell */}
      <Path d="M6 7v10M3 9.5v5M18 7v10M21 9.5v5M6 12h12" {...base(color)} />
    </Svg>
  )
}

export function HistoryIcon({ color, size = 24 }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={9} {...base(color)} />
      <Path d="M12 7v5l3 2" {...base(color)} />
    </Svg>
  )
}

export function StatsIcon({ color, size = 24 }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M4 20h16" {...base(color)} />
      <Rect x={5} y={12} width={3} height={6} {...base(color)} />
      <Rect x={10.5} y={7} width={3} height={11} {...base(color)} />
      <Rect x={16} y={4} width={3} height={14} {...base(color)} />
    </Svg>
  )
}

export function ProgramsIcon({ color, size = 24 }: P) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={4} y={5} width={16} height={15} rx={2} {...base(color)} />
      <Path d="M4 10h16M9 3v4M15 3v4M8 14h3M8 17h6" {...base(color)} />
    </Svg>
  )
}
