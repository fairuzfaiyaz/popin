import {
  CanvasTexture,
  Color,
  type ColorRepresentation,
  ExtrudeGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshPhysicalMaterial,
  NoToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  WebGLRenderer,
} from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'

/**
 * The big number and the glass speech bubble floating over it. The page lays the
 * digits out in ordinary HTML; this draws them in the same places, so the glass
 * has something real to bend.
 */

/** A digit's box, in ems of its own font size. CSS uses the same two numbers. */
export const CELL = { width: 0.575, height: 0.8 }
const BLANK = 10
const EMPTY = 11
const FOV = 30
const DISTANCE = 10

export type GlassNumber = {
  /** Four characters: a digit, `_` for a place still to fill, or a space. */
  show: (text: string) => void
  /** Moves the digits to wherever the page now has them. */
  arrange: () => void
  /** Keeps the bubble small and over one place, so the number stays readable. Null: back to full size. */
  aim: (place: number | null) => void
  /** A small knock, as when a digit is typed. `place` is 0 to 3. */
  tap: (place: number) => void
  refuse: () => void
  /** The bubble swallows the screen. */
  enter: () => void
  recolor: () => void
  dispose: () => void
}

type Spring = { at: number; to: number; speed: number }
const spring = (at: number): Spring => ({ at, to: at, speed: 0 })
function move(s: Spring, dt: number, stiffness: number, damping: number): number {
  s.speed += ((s.to - s.at) * stiffness - s.speed * damping) * dt
  s.at += s.speed * dt
  return s.at
}

/** Everything slow to make. There is one, kept between screens so that only the first one waits. */
type Stage = ReturnType<typeof buildStage>
let stage: Stage | undefined

function buildStage() {
  const coarse = matchMedia('(pointer: coarse)').matches
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  renderer.toneMapping = NoToneMapping
  const ratio = Math.min(devicePixelRatio, coarse ? 1.6 : 1.75)
  renderer.setPixelRatio(ratio)
  renderer.domElement.setAttribute('aria-hidden', 'true')
  // A browser may take the graphics card back at any time. Start again from nothing when it does.
  renderer.domElement.addEventListener('webglcontextlost', () => {
    stage = undefined
  })

  const scene = new Scene()
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 50)
  camera.position.z = DISTANCE
  const pmrem = new PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  scene.environment = pmrem.fromScene(room, 0.03).texture
  room.dispose()
  pmrem.dispose()

  const atlas = drawAtlas(coarse ? 512 : 1024)
  atlas.anisotropy = 8
  const background = { value: new Color() }
  const ink = { value: new Color() }
  const plane = new PlaneGeometry(1, 1)
  const digits = [0, 1, 2, 3].map(() => {
    const material = new ShaderMaterial({
      uniforms: {
        atlas: { value: atlas },
        background,
        ink,
        from: { value: BLANK },
        to: { value: BLANK },
        roll: { value: 1 },
      },
      vertexShader:
        'varying vec2 place; void main() { place = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform sampler2D atlas; uniform vec3 background; uniform vec3 ink;
        uniform float from; uniform float to; uniform float roll; varying vec2 place;
        float glyph(float n, vec2 p) {
          vec2 cell = vec2(mod(n, 4.0), 2.0 - floor(n / 4.0));
          float inside = step(0.0, p.y) * step(p.y, 1.0);
          vec2 at = (cell + clamp(p, 0.004, 0.996)) / vec2(4.0, 3.0);
          return textureGrad(atlas, at, dFdx(place) / vec2(4.0, 3.0), dFdy(place) / vec2(4.0, 3.0)).r * inside;
        }
        void main() {
          float old = glyph(from, place - vec2(0.0, roll));
          float now = glyph(to, place + vec2(0.0, 1.0 - roll));
          gl_FragColor = vec4(mix(background, ink, max(old, now)), 1.0);
          #include <colorspace_fragment>
        }`,
    })
    const mesh = new Mesh(plane, material)
    scene.add(mesh)
    return {
      mesh,
      uniforms: material.uniforms as Record<'from' | 'to' | 'roll', { value: number }>,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    }
  })

  const glass = new MeshPhysicalMaterial({
    transmission: 1,
    thickness: 1.5,
    ior: 1.32,
    roughness: 0,
    dispersion: 7,
    clearcoat: 1,
    attenuationDistance: 9,
  })
  const bubble = new Mesh(bubbleShape(coarse), glass)
  const drop = new Mesh(new SphereGeometry(0.42, 64, 64), glass)
  scene.add(bubble, drop)

  return { coarse, renderer, ratio, scene, camera, background, ink, digits, glass, bubble, drop }
}

/** Builds the stage and its shaders without holding up the page. */
export async function prepareGlass(): Promise<void> {
  stage ??= buildStage()
  await stage.renderer.compileAsync(stage.scene, stage.camera)
}

export function createGlassNumber(
  holder: HTMLElement,
  boxes: () => DOMRect[],
  { calm, grown, onLost }: { calm: boolean; grown: boolean; onLost: () => void },
): GlassNumber {
  stage ??= buildStage()
  const here = stage
  const { coarse, renderer, scene, camera, background, ink, digits, glass, bubble, drop } = here
  for (const { uniforms } of digits) {
    uniforms.from.value = uniforms.to.value = BLANK
    uniforms.roll.value = 1
  }
  holder.append(renderer.domElement)
  renderer.domElement.addEventListener('webglcontextlost', onLost)

  const body = {
    x: spring(0),
    y: spring(0),
    size: spring(calm || grown ? 1 : 0),
    spin: spring(0),
    shake: spring(0),
  }
  const aimed = { x: spring(0.11), y: spring(0), size: spring(1) }
  let place: number | null = null
  const trail = { x: spring(0), y: spring(0) }
  const pointer = { x: 0, y: 0 }
  body.size.to = 1
  if (grown) {
    // The flat bubble was already there: give it a nudge as it turns to glass.
    body.size.speed = -1.6
    body.spin.speed = 2.2
  }
  let unit = 1
  let center = { x: 0, y: 0 }
  let stacked = false
  let entering = 0
  let frame = 0
  let last = 0
  let slow = 0
  let stalls = 0
  let still = calm

  function arrange(snap = false): void {
    const area = holder.getBoundingClientRect()
    if (!area.width || !area.height) return
    snap ||= still
    if (renderer.domElement.clientWidth !== area.width || renderer.domElement.clientHeight !== area.height) {
      renderer.setSize(area.width, area.height)
      camera.aspect = area.width / area.height
      camera.updateProjectionMatrix()
      snap = true
    }
    const tall = 2 * Math.tan((FOV * Math.PI) / 360) * DISTANCE
    const scale = tall / area.height
    const places = boxes()
    places.forEach((box, i) => {
      const d = digits[i]
      if (!d) return
      d.x = (box.left + box.width / 2 - area.left - area.width / 2) * scale
      d.y = -(box.top + box.height / 2 - area.top - area.height / 2) * scale
      d.w = box.width * scale
      d.h = box.height * scale
      if (snap) placeDigit(d, 1)
    })
    const [first, , , end] = digits
    if (!first || !end) return
    unit = first.h / CELL.height
    stacked = Math.abs(first.y - end.y) > first.h / 2
    center = { x: (first.x + end.x) / 2, y: (first.y + end.y) / 2 }
    follow()
    if (snap) for (const s of Object.values(aimed)) s.at = s.to
    if (still) draw()
  }

  function follow(): void {
    const target = place === null ? undefined : digits[place]
    aimed.x.to = target ? (target.x - center.x) / unit + 0.1 : 0.11
    aimed.y.to = target ? (target.y - center.y) / unit + 0.12 : 0
    aimed.size.to = target ? 0.5 : 1
  }

  function placeDigit(d: (typeof digits)[number], amount: number): void {
    const { position, scale } = d.mesh
    position.x += (d.x - position.x) * amount
    position.y += (d.y - position.y) * amount
    scale.x += (d.w - scale.x) * amount
    scale.y += (d.h - scale.y) * amount
  }

  function draw(now = 0): void {
    const t = now / 1000
    const s = unit * (coarse ? 0.29 : 0.255) * Math.max(0.001, body.size.at * aimed.size.at)
    const grow = entering ? 1 + ((now - entering) / 230) ** 3 : 1
    const drift = still ? 0 : 1
    bubble.position.set(
      center.x + unit * (aimed.x.at + body.x.at + body.shake.at + Math.sin(t * 0.6) * 0.03 * drift),
      center.y + unit * (aimed.y.at + body.y.at + Math.sin(t * 0.9) * 0.025 * drift),
      Math.min(6, 1.76 * s * Math.sqrt(grow)),
    )
    bubble.scale.setScalar(s * grow)
    bubble.rotation.set(
      0.22 - body.y.at * 0.8 + Math.sin(t * 0.7) * 0.08 * drift,
      -0.42 + body.x.at * 1.1 + body.spin.at + Math.sin(t * 0.5) * 0.12 * drift,
      0.14 + Math.sin(t * 0.4) * 0.05 * drift,
    )
    drop.position.set(
      center.x + unit * ((stacked ? -0.36 : -0.78) + trail.x.at + Math.cos(t * 0.45) * 0.05 * drift),
      center.y + unit * ((stacked ? 0.62 : 0.27) + trail.y.at + Math.sin(t * 0.55) * 0.06 * drift),
      1.5 * s,
    )
    drop.scale.setScalar(s)
    drop.visible = !entering
    renderer.render(scene, camera)
  }

  function loop(now: number): void {
    frame = requestAnimationFrame(loop)
    // A frame can be stamped earlier than the moment it was asked for; time must not run backwards.
    const gap = Math.max(0, now - last)
    last = now
    if (gap > 250) {
      // One long gap is a hiccup or a sleeping tab; several mean this device cannot keep up.
      if (++stalls > 3) settle()
      return
    }
    stalls = 0
    const dt = Math.min(gap, 34) / 1000
    adapt(gap)
    body.x.to = pointer.x * 0.2
    body.y.to = pointer.y * 0.12
    trail.x.to = pointer.x * 0.32
    trail.y.to = pointer.y * 0.2
    move(body.x, dt, 26, 7)
    move(body.y, dt, 26, 7)
    move(trail.x, dt, 9, 4)
    move(trail.y, dt, 9, 4)
    move(aimed.x, dt, 70, 12)
    move(aimed.y, dt, 70, 12)
    move(aimed.size, dt, 90, 13)
    move(body.size, dt, 120, 11)
    move(body.spin, dt, 60, 8)
    move(body.shake, dt, 620, 15)
    for (const d of digits) {
      placeDigit(d, 1 - Math.exp(-dt * 13))
      d.uniforms.roll.value += (1 - d.uniforms.roll.value) * (1 - Math.exp(-dt * 11))
      if (d.uniforms.roll.value > 0.999) d.uniforms.roll.value = 1
    }
    draw(now)
  }

  /** Trades sharpness for smoothness on slower devices, and stops moving as a last resort. */
  function adapt(gap: number): void {
    slow = slow * 0.96 + (gap > 30 ? 0.04 : 0)
    if (slow < 0.7) return
    slow = 0
    if (here.ratio > 1) {
      here.ratio = Math.max(1, here.ratio - 0.35)
      renderer.setPixelRatio(here.ratio)
    } else if (gap > 90 && !entering) {
      settle()
    }
  }

  function settle(): void {
    still = true
    stop()
    body.size.at = 1
    for (const d of digits) {
      placeDigit(d, 1)
      d.uniforms.roll.value = 1
    }
    draw()
  }

  function start(): void {
    if (frame || still) return
    last = performance.now()
    frame = requestAnimationFrame(loop)
  }
  function stop(): void {
    cancelAnimationFrame(frame)
    frame = 0
  }

  function recolor(): void {
    const style = getComputedStyle(holder)
    background.value.set(style.backgroundColor as ColorRepresentation)
    ink.value.set(style.color as ColorRepresentation)
    scene.background = background.value
    const dark = background.value.getHSL({ h: 0, s: 0, l: 0 }).l < 0.4
    scene.environmentIntensity = dark ? 0.7 : 1.1
    glass.attenuationColor.set(dark ? '#cfdcff' : '#eef3ff')
    if (still) draw()
  }

  const onPointer = (e: PointerEvent) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1
    pointer.y = 1 - (e.clientY / innerHeight) * 2
  }
  const onVisible = () => (document.hidden ? stop() : start())
  const resize = new ResizeObserver(() => arrange())
  resize.observe(holder)
  window.addEventListener('pointermove', onPointer, { passive: true })
  document.addEventListener('visibilitychange', onVisible)
  recolor()
  arrange(true)
  if (still) draw()
  else start()

  return {
    show(text) {
      ;[...text].forEach((char, i) => {
        const d = digits[i]
        const next = char === '_' ? EMPTY : char === ' ' ? BLANK : Number(char)
        if (!d || d.uniforms.to.value === next) return
        d.uniforms.from.value = d.uniforms.to.value
        d.uniforms.to.value = next
        d.uniforms.roll.value = still ? 1 : 0
      })
      if (still) draw()
    },
    arrange,
    aim(next) {
      place = next
      follow()
      if (still) {
        for (const s of Object.values(aimed)) s.at = s.to
        draw()
      }
    },
    tap(place) {
      body.size.speed -= 2.4
      body.x.speed += (place - 1.5) * 0.35
      body.spin.speed += 1.6
    },
    refuse() {
      body.shake.speed = 2.6
    },
    enter() {
      if (!still) entering = performance.now()
    },
    recolor,
    dispose() {
      stop()
      resize.disconnect()
      window.removeEventListener('pointermove', onPointer)
      document.removeEventListener('visibilitychange', onVisible)
      renderer.domElement.removeEventListener('webglcontextlost', onLost)
      renderer.domElement.remove()
    },
  }
}

/** Every glyph once, four to a row: 0 to 9, a blank, and the line for an empty place. */
function drawAtlas(width: number): CanvasTexture {
  const height = Math.round((width * CELL.height) / CELL.width)
  const canvas = document.createElement('canvas')
  canvas.width = width * 4
  canvas.height = height * 3
  const pen = canvas.getContext('2d')!
  const em = height / CELL.height
  pen.fillStyle = '#000'
  pen.fillRect(0, 0, canvas.width, canvas.height)
  pen.fillStyle = '#fff'
  pen.textAlign = 'center'
  pen.font = `600 ${em}px "Geist Variable", sans-serif`
  for (let n = 0; n < 12; n++) {
    const x = (n % 4) * width
    const y = Math.floor(n / 4) * height
    pen.save()
    pen.beginPath()
    pen.rect(x, y, width, height)
    pen.clip()
    if (n < 10) pen.fillText(String(n), x + width / 2, y + height / 2 + em * 0.355)
    if (n === EMPTY) pen.fillRect(x + width * 0.1, y + height / 2 + em * 0.275, width * 0.8, em * 0.08)
    pen.restore()
  }
  const texture = new CanvasTexture(canvas)
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  return texture
}

/** A rounded speech bubble, blown up until it is nearly round. */
function bubbleShape(coarse: boolean) {
  const [w, h, r] = [2.6, 1.9, 0.85]
  const [x, y] = [-w / 2, -h / 2]
  const s = new Shape()
  s.moveTo(x + r, y + h)
  s.lineTo(x + w - r, y + h)
  s.quadraticCurveTo(x + w, y + h, x + w, y + h - r)
  s.lineTo(x + w, y + r)
  s.quadraticCurveTo(x + w, y, x + w - r, y)
  s.lineTo(x + r + 0.55, y)
  s.quadraticCurveTo(x + 0.35, y - 0.12, x - 0.05, y - 0.5)
  s.quadraticCurveTo(x + 0.18, y + 0.1, x, y + r)
  s.lineTo(x, y + h - r)
  s.quadraticCurveTo(x, y + h, x + r, y + h)
  const puffed = new ExtrudeGeometry(s, {
    depth: 0.12,
    bevelThickness: 0.55,
    bevelSize: 0.385,
    bevelSegments: coarse ? 20 : 32,
    curveSegments: coarse ? 40 : 70,
  })
  puffed.center()
  // Extruded sides come out faceted; sharing their corners makes the glass smooth.
  puffed.deleteAttribute('uv')
  puffed.deleteAttribute('normal')
  const smooth = mergeVertices(puffed, 1e-3)
  smooth.computeVertexNormals()
  puffed.dispose()
  return smooth
}
