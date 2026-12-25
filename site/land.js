// The night terrain of the first scene, in plain WebGL. The road is the sample run: seven stops, and the dead ends beside it.
const NIGHT = [0.043, 0.071, 0.125], Z0 = 4, Z1 = -104
const roadX = z => 8 * Math.sin(z * 0.066) + 4.5 * Math.sin(z * 0.031 + 1)
const mix = (a, b, t) => a + (b - a) * t, clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const rnd = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s) }
const noise = (x, y) => { const i = Math.floor(x), j = Math.floor(y), u = smooth(0, 1, x - i), v = smooth(0, 1, y - j); return mix(mix(rnd(i, j), rnd(i + 1, j), u), mix(rnd(i, j + 1), rnd(i + 1, j + 1), u), v) }
/** Smooth hills with a valley where the road goes. */
const height = (x, z) => {
  const d = Math.abs(x - roadX(z)), wall = smooth(3, 34, d)
  return noise(x * 0.055 + 9, z * 0.055) * 15 * wall + noise(x * 0.13, z * 0.13 + 4) * 4.5 * smooth(2, 20, d) + noise(x * 0.3, z * 0.3) * 0.7 + wall * wall * 9
}

const LAND_V = `#version 300 es
in vec3 p; in vec3 n; uniform mat4 m; out vec3 w; out vec3 nn; void main(){ w=p; nn=n; gl_Position=m*vec4(p,1.); }`
const LAND_F = `#version 300 es
precision highp float; in vec3 w; in vec3 nn; out vec4 o; uniform vec3 eye, head; uniform float lit, warm;
float road(float z){ return 8.*sin(z*.066)+4.5*sin(z*.031+1.); }
void main(){
  vec3 n=normalize(nn); float moon=max(dot(n,normalize(vec3(-.55,.62,-.3))),0.);
  vec3 c=mix(vec3(.045,.072,.13),vec3(.165,.235,.385),moon*moon)*(0.8+w.y*.03);
  float k=w.y/1.25, f=fwidth(k), l=1.-smoothstep(0.,1.4,abs(fract(k-.5)-.5)/f), b=1.-smoothstep(0.,1.7,abs(fract(k/4.-.5)-.5)/fwidth(k/4.));
  float far=distance(eye,w); c+=vec3(.36,.5,.78)*(l*.2+b*.34)*exp(-far*.013)*smoothstep(1.1,.35,f);
  float d=w.x-road(w.z); vec3 amber=vec3(1.,.62,.2);
  c+=amber*(exp(-d*d*.09)*.34+exp(-abs(d)*.17)*.13)*smoothstep(lit-3.,lit+3.,w.z)*(.45+.55*max(n.y,0.))*smoothstep(15.,3.,w.z);
  float r=distance(head,w); c+=mix(vec3(.62,.76,1.),amber,warm)*exp(-r*.3)*.55;
  o=vec4(mix(vec3(${NIGHT}),c,exp(-pow(far*.0092,2.))*smoothstep(75.,45.,abs(w.x))),1.); }`
const LINE_V = `#version 300 es
in vec3 p; in vec3 q; uniform mat4 m; out vec3 a; out vec3 w; void main(){ a=q; w=p; gl_Position=m*vec4(p,1.); }`
// a.x: across the line, a.y: the call at which this point is reached, a.z: 1 on a dead end
const LINE_F = `#version 300 es
precision highp float; in vec3 a; in vec3 w; out vec4 o; uniform float now, lit, dim; uniform vec3 eye;
void main(){ if(a.y>now) discard; float x=abs(a.x), core=smoothstep(.22,.12,x), glow=exp(-x*x*7.)*(1.-x);
  float on=(1.-a.z)*smoothstep(lit-1.,lit+1.,w.z); vec3 c=mix(vec3(.72,.83,1.),vec3(1.,.69,.27),on);
  float s=mix(1.,dim,a.z)*exp(-pow(distance(eye,w)*.007,2.)); o=vec4(c*min(1.,core*.95+glow*(.2+.4*on))*s,1.); }`
const DOT_V = `#version 300 es
in vec3 p; in vec3 q; uniform mat4 m; uniform float now, size, lit; out vec3 a; out float on; void main(){ a=q; on=(1.-q.z)*step(lit,p.z); gl_Position=m*vec4(p,1.); gl_PointSize=q.y>now?0.:min(q.x*size/gl_Position.w,size*.042); gl_Position.z-=3./gl_Position.w; }`
const DOT_F = `#version 300 es
precision highp float; in vec3 a; in float on; out vec4 o; uniform float dim; void main(){ float r=length(gl_PointCoord-.5)*2.; if(r>1.) discard;
  float s=smoothstep(.34,.24,r)+pow(1.-r,2.5)*.5; o=vec4(mix(vec3(.82,.9,1.),vec3(1.,.71,.3),a.z>.5?0.:on)*s*(a.z==1.?dim:1.),1.); }`

/** kept: for each call, whether it was kept. Returns null if the browser has no WebGL. */
export function createLand(canvas, kept) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' }); if (!gl) return null
  const program = (v, f) => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x) } gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 1, v === LAND_V ? 'n' : 'q'); gl.linkProgram(p); return { p, u: new Proxy({}, { get: (c, k) => c[k] ??= gl.getUniformLocation(p, k) }) } }
  const mesh = (data, index) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12) } if (index) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index), gl.STATIC_DRAW) } return { v, n: index ? index.length : data.length / 6 } }

  // Ground
  const NX = 190, NZ = 250, land = [], idx = []
  for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) { const x = -76 + 152 * i / NX, z = 44 - 214 * j / NZ, e = 0.5, a = height(x - e, z) - height(x + e, z), b = height(x, z - e) - height(x, z + e), k = Math.hypot(a, 1, b); land.push(x, height(x, z), z, a / k, 1 / k, b / k); if (i < NX && j < NZ) { const o = j * (NX + 1) + i; idx.push(o, o + NX + 1, o + 1, o + 1, o + NX + 1, o + NX + 2) } }
  // Stops on the road, and a dead end for each call that was cut
  const total = kept.filter(Boolean).length, zOf = k => mix(Z0, Z1, k / total), legs = []; let done = 0
  kept.forEach((yes, i) => {
    if (yes) { const a = zOf(done), b = zOf(++done); legs.push(t => { const z = mix(a, b, t); return [roadX(z), z] }) }
    else { const z = zOf(done), side = rnd(i, 3) > 0.5 === i % 3 > 0 ? 1 : -1, x = roadX(z), len = 9 + rnd(i, 7) * 7, turn = (rnd(i, 9) - 0.6) * 12; legs.push(t => { const u = t < 0.62 ? t / 0.62 : 1 - (t - 0.62) / 0.38; return [x + side * len * u, z + turn * u * u + Math.sin(u * 5) * 0.9 * u] }) }
  })
  const line = [], dots = [], up = 0.22
  const strip = (at, from, to, reach, dead, wide) => { const N = 44, pts = Array.from({ length: N + 1 }, (_, i) => at(mix(from, to, i / N))); for (let i = 0; i < N; i++) { const side = j => { const a = pts[Math.max(0, j - 1)], b = pts[Math.min(N, j + 1)], k = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / k * wide, nz = (b[0] - a[0]) / k * wide; return [-1, 1].map(s => { const x = pts[j][0] + nx * s, z = pts[j][1] + nz * s; return [x, Math.max(height(x, z), height(pts[j][0], pts[j][1])) + up, z, s, reach + mix(from, to, j / N), dead] }) }, [a, b] = side(i), [c, d] = side(i + 1); line.push(...a, ...b, ...c, ...c, ...b, ...d) } }
  legs.forEach((at, i) => { strip(at, 0, kept[i] ? 1 : 0.62, i, kept[i] ? 0 : 1, kept[i] ? 1.15 : 0.8); const [x, z] = at(kept[i] ? 1 : 0.62); dots.push(x, height(x, z) + 0.5, z, kept[i] ? 2.1 : 1.3, i + (kept[i] ? 0.96 : 0.6), kept[i] ? 0 : 1) })
  dots.push(roadX(Z0), height(roadX(Z0), Z0) + 0.5, Z0, 1.6, -1, 0)
  // Other places that are known already
  for (let i = 0, n = 0; n < 34 && i < 400; i++) { const x = -52 + rnd(i, 21) * 104, z = 18 - rnd(i, 22) * 150; if (x - roadX(z) > 13) { n++; dots.push(x, height(x, z) + 0.4, z, 0.8 + rnd(i, 23) * 0.8, -1, 2) } }
  const A = program(LAND_V, LAND_F), L = program(LINE_V, LINE_F), D = program(DOT_V, DOT_F), ground = mesh(land, idx), lines = mesh(line), points = mesh(dots)

  let to = null, cam = null, frame = 0, seen = true, view = null; const still = matchMedia('(prefers-reduced-motion: reduce)')
  const sub = (a, b) => a.map((v, i) => v - b[i]), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => { const k = Math.hypot(...a) || 1; return a.map(v => v / k) }, dot = (a, b) => a.reduce((t, v, i) => t + v * b[i], 0)
  function matrix(eye, look, aspect, shift) {
    const f = 1 / Math.tan((aspect < 1 ? 60 : 44) * Math.PI / 360), z = unit(sub(eye, look)), x = unit(cross([0, 1, 0], z)), y = cross(z, x), V = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1], P = [f / aspect, 0, 0, 0, 0, f, 0, 0, -shift[0], -shift[1], -1.002, -1, 0, 0, -1.002, 0]
    return V.map((_, i) => { const c = i >> 2, r = i % 4; return P[r] * V[c * 4] + P[4 + r] * V[c * 4 + 1] + P[8 + r] * V[c * 4 + 2] + P[12 + r] * V[c * 4 + 3] })
  }
  const place = now => { const i = clamp(Math.floor(now), 0, legs.length - 1), [x, z] = legs[i](clamp(now - i)); return [x, height(x, z) + 0.6, z] }
  const roadAt = now => { const i = Math.floor(clamp(now, 0, legs.length - 0.001)), before = kept.slice(0, i).filter(Boolean).length; return zOf(before + (kept[i] ? clamp(now - i) : 0)) }

  /** s: { now: calls done, at: the call that the camera follows, lit: 0..1 of the road, dim: brightness of dead ends, high: 0..1 above the first view, wide: 0..1 to see the whole road } */
  function set(s) {
    // The camera follows the road, not the dead ends, so it does not shake.
    const z = still.matches ? mix(Z0, Z1, 0.4) : (roadAt(s.at) + roadAt(s.at - 0.7) + roadAt(s.at + 0.7)) / 3, x = roadX(z), blend = (a, b, t) => a.map((v, i) => mix(v, b[i], t)), wide = still.matches ? 1 : s.wide, high = still.matches ? 0 : s.high
    const near = { eye: [x * 0.72 + 5, 15, z + 21], look: [x, 1, z - 7] }, first = { eye: [21, 31, 40], look: [2, -2, -26] }, all = { eye: [30, 74, 6], look: [1, -4, -50] }
    to = { ...s, eye: blend(blend(near.eye, first.eye, high), all.eye, wide), look: blend(blend(near.look, first.look, high), all.look, wide), litZ: s.lit <= 0 ? 999 : mix(Z0 + 4, Z1 - 4, s.lit) }
    cam ??= { eye: to.eye, look: to.look, now: to.now, dim: to.dim, litZ: to.litZ }; frame ||= requestAnimationFrame(draw)
  }
  let last = -1e9
  function draw(t) {
    frame = 0; if (!to || !seen) return
    const k = still.matches ? 1 : 1 - Math.exp(-Math.min(50, t - last || 16) / 110); last = t; let off = 0
    for (const n of ['eye', 'look']) cam[n] = cam[n].map((v, i) => { off += Math.abs(to[n][i] - v); return mix(v, to[n][i], k) })
    for (const n of ['now', 'dim']) { off += Math.abs(to[n] - cam[n]); cam[n] = mix(cam[n], to[n], k) }
    cam.litZ = to.litZ > 900 ? 999 : cam.litZ > 900 ? Z0 + 4 : mix(cam.litZ, to.litZ, k); if (to.litZ < 900) off += Math.abs(cam.litZ - to.litZ)
    const dpr = Math.min(devicePixelRatio || 1, 1.75), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr); if (!w || !h) return
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const aspect = w / h, m = matrix(cam.eye, cam.look, aspect, aspect > 1 ? [0.3, 0] : [0, -0.4]), head = place(cam.now); view = { m, head }
    gl.viewport(0, 0, w, h); gl.clearColor(...NIGHT, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true)
    const use = (p, v) => { gl.useProgram(p.p); gl.uniformMatrix4fv(p.u.m, false, m); gl.uniform1f(p.u.lit, cam.litZ); gl.uniform1f(p.u.now, cam.now); gl.uniform1f(p.u.dim, cam.dim); gl.uniform3fv(p.u.eye, cam.eye); gl.bindVertexArray(v.v) }
    use(A, ground); gl.uniform3fv(A.u.head, head); gl.uniform1f(A.u.warm, to.lit > 0 ? 1 : 0); gl.drawElements(gl.TRIANGLES, ground.n, gl.UNSIGNED_INT, 0)
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false)
    use(L, lines); gl.drawArrays(gl.TRIANGLES, 0, lines.n)
    use(D, points); gl.uniform1f(D.u.size, h * 1.5); gl.drawArrays(gl.POINTS, 0, points.n)
    if (off > 0.02) frame = requestAnimationFrame(draw)
  }
  const again = () => { frame ||= requestAnimationFrame(draw) }
  new ResizeObserver(again).observe(canvas); new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) again() }).observe(canvas)
  canvas.addEventListener('webglcontextlost', () => document.body.classList.add('flat'))
  return { set, look: () => view }
}
