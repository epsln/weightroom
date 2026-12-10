/** Small SVG charts for the Statistics tab (no charting dependency). */
import { useMemo, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native'
import Svg, { Circle, G, Line as SvgLine, Path, Rect, Text as SvgText } from 'react-native-svg'
import { colors } from './ui'

export const LIFT_COLOR = { squat: '#f97316', bench: '#38bdf8', deadlift: '#a78bfa', other: '#64748b' } as const

const PAD = { top: 10, right: 10, bottom: 22, left: 44 }
const GRID = '#262b35'

export interface Pt {
  x: number
  y: number
  /** Shown when the point is selected. */
  label?: string
  sessionId?: string
}

export interface Series {
  name: string
  color: string
  points: Pt[]
  /** line (default), step (step-after line), or dots only. */
  kind?: 'line' | 'step' | 'dots'
  dashed?: boolean
  opacity?: number
  /** Bigger dots, e.g. PRs. */
  emphasis?: boolean
  /** Hidden from the legend. */
  noLegend?: boolean
}

function useWidth() {
  const [w, setW] = useState(0)
  return [w, (e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)] as const
}

/** ~5 round ticks covering [lo, hi]. */
function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return []
  if (lo === hi) {
    lo -= 1
    hi += 1
  }
  const raw = (hi - lo) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw
  const out = []
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.001; v += step) out.push(Number(v.toFixed(6)))
  return out
}

const fmtTick = (v: number) => (Math.abs(v) >= 10000 ? `${Math.round(v / 1000)}k` : `${Number(v.toFixed(1))}`)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Month (or year) ticks for a time axis in ms. */
function timeTicks(lo: number, hi: number): { v: number; label: string }[] {
  const span = (hi - lo) / 86400000
  const stepMonths = span > 1500 ? 12 : span > 700 ? 6 : span > 300 ? 3 : span > 120 ? 2 : 1
  const d = new Date(lo)
  d.setDate(1)
  d.setHours(0, 0, 0, 0)
  d.setMonth(Math.ceil(d.getMonth() / stepMonths) * stepMonths)
  const out = []
  while (d.getTime() <= hi) {
    if (d.getTime() >= lo) {
      const label = stepMonths >= 12 || d.getMonth() === 0 ? String(d.getFullYear()) : MONTHS[d.getMonth()]
      out.push({ v: d.getTime(), label })
    }
    d.setMonth(d.getMonth() + stepMonths)
  }
  if (out.length === 0 && span < 45) {
    // Short span: a few day ticks.
    const step = Math.max(1, Math.round(span / 4)) * 86400000
    for (let t = lo; t <= hi; t += step) {
      const x = new Date(t)
      out.push({ v: t, label: `${x.getDate()} ${MONTHS[x.getMonth()]}` })
    }
  }
  return out
}

export const fmtDay = (t: number) => {
  const d = new Date(t)
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

export function Legend({ items }: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <View style={s.legend}>
      {items.map((i) => (
        <View key={i.name} style={s.legendItem}>
          <View style={[s.swatch, { backgroundColor: i.dashed ? 'transparent' : i.color, borderColor: i.color }]} />
          <Text style={s.legendText}>{i.name}</Text>
        </View>
      ))}
    </View>
  )
}

/**
 * Line / dot chart. `time` makes x a timestamp (ms) with month ticks; otherwise x is numeric
 * and `xLabel` formats ticks. Touch the chart to inspect the nearest point.
 */
export function LineChart({
  series,
  height = 220,
  time = true,
  xLabel = (v) => String(v),
  yUnit = '',
  xDomain,
  onOpenSession,
  empty = 'No data in this range.',
}: {
  series: Series[]
  height?: number
  time?: boolean
  xLabel?: (v: number) => string
  yUnit?: string
  xDomain?: [number | null, number | null]
  onOpenSession?: (id: string) => void
  empty?: string
}) {
  const [width, onLayout] = useWidth()
  const [sel, setSel] = useState<{ series: Series; pt: Pt } | null>(null)
  const geo = useMemo(() => {
    const all = series.flatMap((x) => x.points)
    if (all.length === 0) return null
    let x0 = xDomain?.[0] ?? Math.min(...all.map((p) => p.x))
    let x1 = xDomain?.[1] ?? Math.max(...all.map((p) => p.x))
    if (x0 === x1) {
      x0 -= time ? 86400000 * 3 : 1
      x1 += time ? 86400000 * 3 : 1
    }
    const ys = all.map((p) => p.y)
    const pad = (Math.max(...ys) - Math.min(...ys)) * 0.08 || 1
    const yt = niceTicks(Math.min(...ys) - pad, Math.max(...ys) + pad)
    return { x0, x1, y0: yt[0], y1: yt[yt.length - 1], yt }
  }, [series, xDomain, time])

  if (!geo) return <Text style={s.empty}>{empty}</Text>
  const iw = Math.max(1, width - PAD.left - PAD.right)
  const ih = height - PAD.top - PAD.bottom
  const sx = (x: number) => PAD.left + ((x - geo.x0) / (geo.x1 - geo.x0)) * iw
  const sy = (y: number) => PAD.top + (1 - (y - geo.y0) / (geo.y1 - geo.y0)) * ih
  const xt = time ? timeTicks(geo.x0, geo.x1) : niceTicks(geo.x0, geo.x1, 6).filter((v) => v >= geo.x0 && v <= geo.x1).map((v) => ({ v, label: xLabel(v) }))

  const path = (pts: Pt[], step: boolean) => {
    const sorted = [...pts].filter((p) => p.x >= geo.x0 && p.x <= geo.x1).sort((a, b) => a.x - b.x)
    return sorted
      .map((p, i) => {
        if (i === 0) return `M${sx(p.x)},${sy(p.y)}`
        return step ? `H${sx(p.x)}V${sy(p.y)}` : `L${sx(p.x)},${sy(p.y)}`
      })
      .join('')
  }

  const touch = (e: GestureResponderEvent) => {
    const { locationX, locationY } = e.nativeEvent
    let best: { series: Series; pt: Pt; d: number } | null = null
    for (const ser of series) {
      for (const pt of ser.points) {
        if (pt.x < geo.x0 || pt.x > geo.x1) continue
        const d = Math.abs(sx(pt.x) - locationX) + Math.abs(sy(pt.y) - locationY) * 0.5
        if (!best || d < best.d) best = { series: ser, pt, d }
      }
    }
    setSel(best ? { series: best.series, pt: best.pt } : null)
  }

  return (
    <View>
      <View onLayout={onLayout} onStartShouldSetResponder={() => true} onResponderGrant={touch} onResponderMove={touch}>
        {width > 0 && (
          <Svg width={width} height={height}>
            {geo.yt.map((v) => (
              <G key={`y${v}`}>
                <SvgLine x1={PAD.left} x2={width - PAD.right} y1={sy(v)} y2={sy(v)} stroke={GRID} strokeWidth={1} />
                <SvgText x={PAD.left - 6} y={sy(v) + 4} fill={colors.muted} fontSize={10} textAnchor="end">
                  {fmtTick(v)}
                </SvgText>
              </G>
            ))}
            {xt.map((t) => (
              <SvgText key={`x${t.v}`} x={sx(t.v)} y={height - 6} fill={colors.muted} fontSize={10} textAnchor="middle">
                {t.label}
              </SvgText>
            ))}
            {series.map((ser) =>
              ser.kind === 'dots' ? (
                <G key={ser.name} opacity={ser.opacity ?? 1}>
                  {ser.points
                    .filter((p) => p.x >= geo.x0 && p.x <= geo.x1)
                    .map((p, i) =>
                      ser.emphasis ? (
                        <Rect key={i} x={sx(p.x) - 4} y={sy(p.y) - 4} width={8} height={8} fill={ser.color}
                          transform={`rotate(45 ${sx(p.x)} ${sy(p.y)})`} />
                      ) : (
                        <Circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={3} fill={ser.color} />
                      ),
                    )}
                </G>
              ) : (
                <Path key={ser.name} d={path(ser.points, ser.kind === 'step')} stroke={ser.color} strokeWidth={2}
                  strokeOpacity={ser.opacity ?? 1} strokeDasharray={ser.dashed ? '5,4' : undefined} fill="none" />
              ),
            )}
            {sel && (
              <G>
                <SvgLine x1={sx(sel.pt.x)} x2={sx(sel.pt.x)} y1={PAD.top} y2={PAD.top + ih} stroke={colors.muted} strokeDasharray="2,3" />
                <Circle cx={sx(sel.pt.x)} cy={sy(sel.pt.y)} r={5} fill="none" stroke={colors.text} strokeWidth={2} />
              </G>
            )}
          </Svg>
        )}
      </View>
      <Legend items={series.filter((x) => !x.noLegend).map((x) => ({ name: x.name, color: x.color, dashed: x.dashed }))} />
      {sel ? (
        <View style={s.tip}>
          <Text style={s.tipText}>
            <Text style={{ color: sel.series.color }}>{sel.series.name}</Text> · {time ? fmtDay(sel.pt.x) : xLabel(sel.pt.x)} ·{' '}
            {sel.pt.label ?? `${Number(sel.pt.y.toFixed(1))}${yUnit ? ` ${yUnit}` : ''}`}
          </Text>
          {sel.pt.sessionId && onOpenSession && (
            <Pressable onPress={() => onOpenSession(sel.pt.sessionId!)} hitSlop={8}>
              <Text style={s.link}>Open session</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <Text style={s.hint}>Touch the chart to inspect a point.</Text>
      )}
    </View>
  )
}

/** Stacked bars, one per category (e.g. week). */
export function StackedBars({
  data,
  keys,
  height = 200,
  label,
  fmtValue = (v) => String(v),
}: {
  data: { x: string; values: Record<string, number> }[]
  keys: { key: string; name: string; color: string }[]
  height?: number
  label: (x: string) => string
  fmtValue?: (v: number) => string
}) {
  const [width, onLayout] = useWidth()
  const [sel, setSel] = useState<number | null>(null)
  if (data.length === 0) return <Text style={s.empty}>No data.</Text>
  const totals = data.map((d) => keys.reduce((n, k) => n + (d.values[k.key] ?? 0), 0))
  const yt = niceTicks(0, Math.max(1, ...totals), 4)
  const y1 = yt[yt.length - 1]
  const iw = Math.max(1, width - PAD.left - PAD.right)
  const ih = height - PAD.top - PAD.bottom
  const bw = iw / data.length
  const sy = (v: number) => PAD.top + (1 - v / y1) * ih
  const labelEvery = Math.ceil(data.length / 5)

  const touch = (e: GestureResponderEvent) => {
    const i = Math.floor((e.nativeEvent.locationX - PAD.left) / bw)
    setSel(i >= 0 && i < data.length ? i : null)
  }

  return (
    <View>
      <View onLayout={onLayout} onStartShouldSetResponder={() => true} onResponderGrant={touch} onResponderMove={touch}>
        {width > 0 && (
          <Svg width={width} height={height}>
            {yt.map((v) => (
              <G key={`y${v}`}>
                <SvgLine x1={PAD.left} x2={width - PAD.right} y1={sy(v)} y2={sy(v)} stroke={GRID} strokeWidth={1} />
                <SvgText x={PAD.left - 6} y={sy(v) + 4} fill={colors.muted} fontSize={10} textAnchor="end">
                  {fmtTick(v)}
                </SvgText>
              </G>
            ))}
            {data.map((d, i) => {
              let acc = 0
              const x = PAD.left + i * bw + bw * 0.15
              return (
                <G key={d.x} opacity={sel == null || sel === i ? 1 : 0.5}>
                  {keys.map((k) => {
                    const v = d.values[k.key] ?? 0
                    if (v <= 0) return null
                    const top = sy(acc + v)
                    const h = sy(acc) - top
                    acc += v
                    return <Rect key={k.key} x={x} y={top} width={bw * 0.7} height={h} fill={k.color} />
                  })}
                  {i % labelEvery === 0 && (
                    <SvgText x={x + bw * 0.35} y={height - 6} fill={colors.muted} fontSize={10} textAnchor="middle">
                      {label(d.x)}
                    </SvgText>
                  )}
                </G>
              )
            })}
          </Svg>
        )}
      </View>
      <Legend items={keys} />
      {sel != null ? (
        <View style={s.tip}>
          <Text style={s.tipText}>
            {label(data[sel].x)} · total {fmtValue(totals[sel])}
            {keys
              .filter((k) => (data[sel].values[k.key] ?? 0) > 0)
              .map((k) => ` · ${k.name} ${fmtValue(data[sel].values[k.key])}`)
              .join('')}
          </Text>
        </View>
      ) : (
        <Text style={s.hint}>Touch a bar for details.</Text>
      )}
    </View>
  )
}

export function ChartCard({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <View style={s.card}>
      <View style={{ gap: 2 }}>
        <Text style={s.title}>{title}</Text>
        {subtitle && <Text style={s.subtitle}>{subtitle}</Text>}
      </View>
      {right}
      {children}
    </View>
  )
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  title: { color: colors.text, fontSize: 17, fontWeight: '600' },
  subtitle: { color: colors.muted, fontSize: 12 },
  empty: { color: colors.muted, paddingVertical: 24, textAlign: 'center' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  swatch: { width: 12, height: 4, borderRadius: 2, borderWidth: 1 },
  legendText: { color: colors.muted, fontSize: 12 },
  tip: { marginTop: 6, gap: 4 },
  tipText: { color: colors.text, fontSize: 13 },
  hint: { color: colors.muted, fontSize: 11, marginTop: 6 },
  link: { color: colors.accent, fontWeight: '600', fontSize: 13 },
})
