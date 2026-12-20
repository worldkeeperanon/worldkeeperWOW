import { useEffect, useRef } from 'react'
import type { WeatherKind } from '@shared/weather'

// A light canvas drawn over the background and portraits (under the text box).
// It never catches clicks, pauses when the window is hidden, and turns into a
// still picture when Windows asks for reduced motion.

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  spin: number
  angle: number
  alpha: number
  life: number
}

const DENSITY: Record<WeatherKind, number> = { none: 0, rain: 0.00022, snow: 0.00011, petals: 0.00004, embers: 0.00006, fog: 0.000006 }

function spawn(kind: WeatherKind, w: number, h: number, anywhere: boolean): Particle {
  const r = Math.random
  const p: Particle = { x: r() * w, y: anywhere ? r() * h : -20, vx: 0, vy: 0, size: 1, spin: 0, angle: r() * Math.PI * 2, alpha: 1, life: 1 }
  switch (kind) {
    case 'rain':
      p.vx = -1.2 - r() * 0.6
      p.vy = 13 + r() * 7
      p.size = 10 + r() * 14
      p.alpha = 0.18 + r() * 0.25
      break
    case 'snow':
      p.vx = -0.3 + r() * 0.6
      p.vy = 0.5 + r() * 1.1
      p.size = 1.2 + r() * 2.8
      p.alpha = 0.5 + r() * 0.45
      break
    case 'petals':
      p.vx = 0.4 + r() * 0.9
      p.vy = 0.6 + r() * 0.9
      p.size = 4 + r() * 4
      p.spin = (r() - 0.5) * 0.06
      p.alpha = 0.65 + r() * 0.3
      break
    case 'embers':
      p.y = anywhere ? r() * h : h + 10
      p.vx = (r() - 0.5) * 0.6
      p.vy = -(0.5 + r() * 1.4)
      p.size = 1 + r() * 2.2
      p.alpha = 0.6 + r() * 0.4
      p.life = 0.6 + r() * 0.4
      break
    case 'fog':
      p.x = anywhere ? r() * w : -w * 0.4
      p.y = h * (0.35 + r() * 0.65)
      p.vx = 0.15 + r() * 0.25
      p.size = w * (0.25 + r() * 0.3)
      p.alpha = 0.08 + r() * 0.1
      break
  }
  return p
}

function draw(ctx: CanvasRenderingContext2D, kind: WeatherKind, p: Particle) {
  ctx.globalAlpha = p.alpha * (kind === 'embers' ? p.life : 1)
  switch (kind) {
    case 'rain':
      ctx.strokeStyle = 'rgba(200, 220, 255, 1)'
      ctx.lineWidth = 1.1
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
      ctx.lineTo(p.x + p.vx * (p.size / p.vy), p.y + p.size)
      ctx.stroke()
      break
    case 'snow':
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
      break
    case 'petals':
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.angle)
      ctx.scale(1, 0.55 + 0.45 * Math.abs(Math.sin(p.angle * 2)))
      ctx.fillStyle = '#f7b8cc'
      ctx.beginPath()
      ctx.ellipse(0, 0, p.size, p.size * 0.6, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      break
    case 'embers': {
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 3)
      g.addColorStop(0, 'rgba(255, 210, 120, 1)')
      g.addColorStop(0.4, 'rgba(255, 120, 40, 0.8)')
      g.addColorStop(1, 'rgba(255, 60, 0, 0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size * 3, 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'fog': {
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size)
      g.addColorStop(0, 'rgba(225, 230, 240, 1)')
      g.addColorStop(1, 'rgba(225, 230, 240, 0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx.fill()
      break
    }
  }
}

function step(kind: WeatherKind, p: Particle, w: number, h: number, t: number): boolean {
  p.x += p.vx + (kind === 'snow' ? Math.sin(t / 900 + p.angle) * 0.3 : kind === 'petals' ? Math.sin(t / 700 + p.angle) * 0.5 : 0)
  p.y += p.vy
  p.angle += p.spin
  if (kind === 'embers') {
    p.life -= 0.0025
    p.x += Math.sin(t / 500 + p.angle) * 0.3
    return p.life > 0 && p.y > -20
  }
  if (kind === 'fog') return p.x - p.size < w
  return p.y < h + 30 && p.x > -60 && p.x < w + 60
}

export function WeatherLayer({ kind }: { kind: WeatherKind }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || kind === 'none') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let particles: Particle[] = []
    let w = 0
    let h = 0
    let frame = 0

    const target = () => Math.max(kind === 'fog' ? 6 : 12, Math.round(w * h * DENSITY[kind]))
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = Math.round(w * ratio)
      canvas.height = Math.round(h * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      particles = Array.from({ length: target() }, () => spawn(kind, w, h, true))
      if (still) paint(0)
    }
    const paint = (t: number) => {
      ctx.clearRect(0, 0, w, h)
      if (kind === 'rain') {
        // A faint cool wash makes rain read as rain even with few drops.
        ctx.globalAlpha = 1
        ctx.fillStyle = 'rgba(40, 60, 90, 0.12)'
        ctx.fillRect(0, 0, w, h)
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i]
        if (!still && !step(kind, p, w, h, t)) particles[i] = spawn(kind, w, h, false)
        draw(ctx, kind, p)
      }
      ctx.globalAlpha = 1
    }
    const loop = (t: number) => {
      if (!document.hidden) paint(t)
      frame = requestAnimationFrame(loop)
    }

    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    if (!still) frame = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      ctx.clearRect(0, 0, w, h)
    }
  }, [kind])

  if (kind === 'none') return null
  return <canvas ref={ref} className={`vn-weather weather-${kind}`} aria-hidden="true" />
}
