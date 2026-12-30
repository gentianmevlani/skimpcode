/**
 * Fragment shaders for the live backgrounds behind Home's top card (owner, 2026-11-09: "add some more shader backgrounds
 * for the main card"). Each is the body of `vec3 shade(vec2 uv, vec2 p, float t)`: `uv` is 0..1 across the card, `p` is
 * the same centred and corrected for the card's shape (short side = 1), `t` is seconds, and `uMouse` (0..1, eased) is the
 * pointer. They return sRGB. The card darkens whatever they draw under its text, so these may be bright. Drawn by
 * components/ui/shader-field.tsx; nothing here is downloaded.
 */

export const SHADER_FIELD_IDS = ['aurora', 'liquid', 'nebula', 'silk', 'orbit', 'neonwave'] as const;
export type ShaderFieldId = (typeof SHADER_FIELD_IDS)[number];
export const isShaderField = (id: string): id is ShaderFieldId => (SHADER_FIELD_IDS as readonly string[]).includes(id);

/** Shared by every shader: hash, value noise and fractal noise. */
export const SHADER_COMMON = /* glsl */ `
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}
`;

export const HERO_SHADERS: Readonly<Record<ShaderFieldId, string>> = {
  /** Northern lights: green and violet curtains that sway over a starry night; the pointer leans them. */
  aurora: /* glsl */ `
vec3 shade(vec2 uv, vec2 p, float t) {
  vec3 sky = mix(vec3(0.01, 0.02, 0.07), vec3(0.03, 0.07, 0.16), smoothstep(0.0, 1.0, uv.y));
  float lean = (uMouse.x - 0.5) * 0.35;
  vec3 col = sky;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float sway = fbm(vec2(uv.x * 2.2 + lean * (fi + 1.0) + t * (0.05 + 0.02 * fi), fi * 7.0 + t * 0.04));
    float centre = 0.36 + 0.14 * fi + 0.28 * sway + 0.05 * sin(uv.x * 4.0 + t * 0.2 + fi);
    float d = uv.y - centre;
    // Squared by hand: GLSL's pow() is undefined for a negative base, and d is negative below the curtain.
    float k = d * (5.0 - fi);
    float curtain = exp(-k * k) * smoothstep(-0.55, 0.0, d);
    float rays = 0.65 + 0.35 * vnoise(vec2(uv.x * 38.0 + fi * 11.0, t * 0.4));
    vec3 tint = mix(vec3(0.10, 0.95, 0.55), vec3(0.55, 0.25, 0.95), clamp(fi * 0.5 + d * 1.5, 0.0, 1.0));
    col += tint * curtain * rays * (0.55 - 0.1 * fi);
  }
  vec2 sp = floor(uv * vec2(180.0, 100.0 * (uRes.y / uRes.x) * 1.8));
  float star = step(0.9965, hash21(sp)) * (0.5 + 0.5 * sin(t * 2.0 + hash21(sp + 3.0) * 6.28));
  col += vec3(star) * smoothstep(0.35, 0.9, uv.y) * 0.8;
  return col;
}`,

  /** Domain-warped ink: slow marbled colour that bends around the pointer. */
  liquid: /* glsl */ `
vec3 shade(vec2 uv, vec2 p, float t) {
  vec2 m = (uMouse - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  vec2 q0 = p * 1.6;
  float pull = exp(-dot(p - m, p - m) * 2.5);
  // Pushed out from the pointer by an amount that fades to nothing at it, so there is no seam where the direction flips.
  q0 += (p - m) * pull * 0.8;
  vec2 q = vec2(fbm(q0 + t * 0.05), fbm(q0 + vec2(5.2, 1.3) - t * 0.04));
  vec2 r = vec2(fbm(q0 + 4.0 * q + vec2(1.7, 9.2) + 0.15 * t), fbm(q0 + 4.0 * q + vec2(8.3, 2.8) + 0.126 * t));
  float f = fbm(q0 + 4.0 * r);
  vec3 col = mix(vec3(0.03, 0.05, 0.22), vec3(0.78, 0.18, 0.55), clamp(f * f * 4.0, 0.0, 1.0));
  col = mix(col, vec3(0.10, 0.80, 0.90), clamp(length(q) * 0.7, 0.0, 1.0) * 0.55);
  col = mix(col, vec3(1.0, 0.85, 0.65), clamp(length(r.x) * 0.55, 0.0, 1.0) * f * 0.8);
  return col * (0.55 + 0.9 * f);
}`,

  /**
   * The owner's nebula (2026-11-11, pasted Shadertoy code, "replace the nebula background with this"): a warm red-to-pink
   * glow and teal-violet clouds, warped by fractal noise, under three drifting layers of blue stars and a few bright
   * twinkling ones. Ported as written: its own hash, noise and 6-octave fbm (named nb* so they keep apart from the
   * shared ones), iTime = t, iResolution = uRes, fragCoord = uv * uRes.
   */
  nebula: /* glsl */ `
float nbH21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float nbN(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = nbH21(i);
  float b = nbH21(i + vec2(1.0, 0.0));
  float c = nbH21(i + vec2(0.0, 1.0));
  float d = nbH21(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float nbFbm(vec2 p) {
  float va = 0.0;
  float amp = 0.5;
  float fr = 1.0;
  for (int i = 0; i < 6; i++) { va += nbN(p * fr) * amp; fr *= 2.0; amp *= 0.5; }
  return va;
}
float nbSt(vec2 uv, float gr, float am, float pos, float bl, float sp, float t) {
  vec2 stUv = (uv + pos) * gr;
  vec2 stUvMov = (uv + pos + vec2(t * 0.05)) * gr;
  vec2 cId = floor(stUv - mix(0.5, 0.0, sp));
  float br = fract(cId.x + cId.y);
  float st = length(fract(stUv) - 0.5);
  float msk = nbFbm(cId);
  return mix(
    smoothstep(1.0 - (msk * 0.6 - br), msk, st) * step(am, msk) * mix(1.0, nbFbm(stUvMov), bl),
    smoothstep(1.0 - msk, 0.8 - msk, st) * step(am, msk) * mix(1.0, nbFbm(stUvMov), bl),
    sp);
}
vec3 shade(vec2 uv, vec2 p, float t) {
  uv -= 0.6;
  float bgMsk = smoothstep(1.0, 0.0, length(uv + 0.2));
  vec2 stUV = uv + t * 0.0125;
  uv.x *= uRes.x / uRes.y;
  vec2 bgUv = uv * 3.0;
  vec2 neUv = stUV * 4.0;
  float neMsk = 0.25 * length(uv * 3.0);
  float stars = nbSt(uv, 128.0, 0.8, 0.5 + t * 0.005, 1.0, 1.0, t);
  stars += nbSt(uv, 64.0, 0.8, 0.5 + t * 0.01, 0.5, 1.0, t);
  stars += nbSt(uv, 32.0, 0.8, 0.5 + t * 0.02, 0.25, 1.0, t);
  float spStars = nbSt(uv, 16.0, 0.85, t * 0.03, 0.125, 0.0, t);
  vec2 w = vec2(nbFbm(bgUv + t * 0.125), nbFbm(bgUv + vec2(50.2, 100.3) - t * 0.125));
  float bg = clamp(1.0 - abs(nbFbm(bgUv + w) - 0.5) * 0.5, 0.0, 1.0);
  float ne = clamp(1.0 - abs(nbFbm(neUv + w) - 0.5) * 0.5, 0.0, 1.0);
  vec3 bgCol = mix(vec3(1.0, 0.0, 0.0), vec3(1.0, 0.5, 1.0), pow(bg, 3.0));
  vec3 neCol = mix(vec3(0.0, 0.5, 0.25), vec3(0.45, 0.25, 0.35), pow(ne, 5.0));
  vec3 spCol = vec3(spStars);
  vec3 col = vec3(stars);
  col += bgCol * bgMsk * 0.5;
  col += max(neCol - neMsk, 0.0);
  col += vec3(0.0, 0.75, 1.0) * stars;
  col *= vec3(0.875, 0.65, 0.95);
  col += spCol * (1.0 + sin(t * 30.0) * 0.125);
  col += spCol * 0.75;
  return col;
}`,

  /**
   * OrbitalFlight by Patrice Terrier (www.objreader.com), added by the owner 2026-11-11 ("add this one"): the Earth from
   * low orbit, sunrise on the left, night with city lights, lightning and aurora on the right, stars and a shooting star.
   * Ported from Shadertoy as written, with two changes for this runner: its grey-noise texture (iChannel0) is the same
   * lattice of random values drawn here (bilinear, 256-wrap, so it reads the same), and with no music (iChannel1) the
   * sunrise stays at its base level. Functions are named of* to keep apart from the shared noise.
   */
  orbit: /* glsl */ `
#define iTime uTime
#define iResolution uRes
#define PLANET_R     1.0
#define CAM_ALT      0.015
#define CAM_PITCH   -0.295
#define CAM_ROLL    -0.06
#define FOCAL        3.6
#define CLOUD_SCALE  2000.0
#define ROT_SPEED    0.0015
#define STAR_ROTATION 1
#define TOWER_H      0.0006
#define CITY_GAIN    0.6
#define METEOR_PERIOD 9.0
#define AUR_LOW      0.0016
#define AUR_HIGH     0.0075
#define AURORA_GAIN  1.0
#define LIGHTNING_GAIN 1.0
#define LIGHTNING_RATE 0.02
#define SUNRISE_BASE  0.55

// The grey-noise texture: one random value per texel on a 256 grid that repeats, read with linear filtering.
float ofCell(vec2 c) { return hash21(mod(floor(c), 256.0) + 0.37); }
float ofTex(vec2 p) {
  vec2 q = p - 0.5;
  vec2 i = floor(q), f = fract(q);
  return mix(mix(ofCell(i), ofCell(i + vec2(1.0, 0.0)), f.x), mix(ofCell(i + vec2(0.0, 1.0)), ofCell(i + vec2(1.0, 1.0)), f.x), f.y);
}
float ofNoise(vec2 p) { return ofTex(p); }
float ofFbm(vec2 p) {
  float f = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { f += a * ofNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return f;
}
float ofHitSphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float h = b * b - c;
  if (h < 0.0) return -1.0;
  return -b - sqrt(h);
}
float ofSunrise() { return SUNRISE_BASE; }
float ofNightFade(float xs) { return 1.0 - smoothstep(0.45, 0.98, xs); }
vec3 ofAtmosphere(vec3 ro, vec3 rd, float xs) {
  float b = dot(ro, rd);
  vec3 cp = ro - rd * b;
  float alt = max(length(cp) - PLANET_R, 0.0) * 1000.0;
  float day = 1.0 - smoothstep(0.0, 0.55, xs);
  vec3 band = mix(vec3(0.27, 0.48, 0.72), vec3(0.50, 0.78, 1.00), day);
  vec3 col = band * smoothstep(5.5, 0.8, alt);
  col += vec3(0.85, 0.97, 1.00) * exp(-alt / 0.35) * (0.15 + 0.85 * day);
  col += vec3(0.02, 0.05, 0.12) * exp(-alt / 2.5);
  float sr = ofSunrise() * (1.0 - smoothstep(0.0, 0.45, xs));
  col += vec3(1.00, 0.42, 0.12) * exp(-alt / 0.9) * sr * 0.9;
  col += vec3(1.00, 0.80, 0.50) * exp(-alt / 0.25) * sr * 0.8;
  return col * (0.25 + 0.75 * ofNightFade(xs));
}
float ofTowerField(vec2 qt) { return smoothstep(0.52, 0.68, ofFbm(qt + 21.0)) * smoothstep(0.40, 0.55, ofFbm(qt * 0.15 + 2.0)); }
float ofNoise3(vec3 p) {
  float iz = floor(p.z), fz = fract(p.z);
  fz = fz * fz * (3.0 - 2.0 * fz);
  float a = ofTex(p.xy + iz * vec2(37.0, 17.0));
  float b = ofTex(p.xy + (iz + 1.0) * vec2(37.0, 17.0));
  return mix(a, b, fz);
}
float ofFbm3(vec3 p) {
  float f = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { f += a * ofNoise3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return f;
}
vec3 ofSpin(vec3 p) { return vec3(p.x, length(p.yz), atan(p.z, p.y) + iTime * ROT_SPEED); }
float ofCumulus(vec3 p, float bot) {
  float h = (length(p) - PLANET_R - bot) / TOWER_H;
  if (h < 0.0 || h > 1.0) return 0.0;
  p = ofSpin(p);
  vec2 qt = p.xz * CLOUD_SCALE * 0.12 + vec2(31.0, -17.0);
  float tw = ofTowerField(qt);
  if (tw < 0.05) return 0.0;
  float top = tw * tw * tw * (0.4 + 0.7 * ofFbm(qt * 3.0));
  vec3 c = vec3(p.xz * CLOUD_SCALE * 1.2, h * 4.0);
  float n = ofFbm3(c);
  return clamp((top - h) * 3.5 + (n - 0.55) * 2.0, 0.0, 1.0) * smoothstep(0.0, 0.15, h);
}
vec4 ofMarchTowers(vec3 ro, vec3 rd, float t0, vec3 L) {
  float bot = 0.00008;
  float t1 = ofHitSphere(ro, rd, PLANET_R + bot + TOWER_H);
  if (t1 < 0.0) return vec4(0.0);
  float dt = (t0 - t1) / 72.0;
  vec3 acc = vec3(0.0);
  float tr = 1.0;
  float t = t1 + dt * fract(sin(dot(rd.xy, vec2(12.9, 78.2))) * 4375.5);
  for (int i = 0; i < 72; i++) {
    vec3 p = ro + rd * t;
    float d = ofCumulus(p, bot);
    if (d > 0.01) {
      float sh = ofCumulus(p + L * TOWER_H * 0.25, bot) + ofCumulus(p + L * TOWER_H * 0.6, bot);
      float lit = exp(-sh * 1.6);
      vec3 c = vec3(0.85, 0.42, 0.24) * lit * 0.85 + vec3(0.11, 0.09, 0.10);
      c += vec3(0.25, 0.22, 0.18) * lit * lit * lit;
      float a = 1.0 - exp(-d * dt * 2500.0);
      acc += tr * a * c;
      tr *= 1.0 - a;
      if (tr < 0.02) break;
    }
    t += dt;
  }
  return vec4(acc, 1.0 - tr);
}
float ofHash1(vec2 c, float k) { return ofCell(c + vec2(k * 37.0, k * 17.0)); }
float ofPointLights(vec2 g, float dens, float fw) {
  vec2 id = floor(g), f = fract(g);
  float r = max(0.10, 0.8 * fw);
  float e = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = id + vec2(float(i), float(j));
      float h = ofHash1(c, 0.0);
      if (h > dens) continue;
      vec2 d = f - vec2(float(i), float(j)) - vec2(ofHash1(c, 1.0), ofHash1(c, 2.0));
      float k = 0.4 + 0.6 * ofHash1(c, 3.0);
      e += k * exp(-dot(d, d) / (r * r));
    }
  }
  return e;
}
vec3 ofStars(vec3 rd) {
  float th = atan(rd.y, rd.z) - iTime * ROT_SPEED * float(STAR_ROTATION);
  vec2 u = vec2(rd.x, th) * (1536.0 / 6.28318);
  return vec3(0.80, 0.86, 1.00) * ofPointLights(u, 0.06, length(fwidth(u))) * 0.55;
}
vec3 ofMeteor(vec2 uv) {
  float per = METEOR_PERIOD;
  float k = floor(iTime / per);
  float ph = fract(iTime / per) * per;
  float h0 = ofHash1(vec2(k, 3.0), 4.0), h1 = ofHash1(vec2(k, 7.0), 5.0), h2 = ofHash1(vec2(k, 11.0), 6.0);
  if (h0 > 0.6) return vec3(0.0);
  float dur = 0.6 + 0.5 * h1;
  float st = h2 * (per - dur);
  float a = (ph - st) / dur;
  if (a < 0.0 || a > 1.0) return vec3(0.0);
  vec2 p0 = vec2(-1.2 + 2.4 * h1, 0.55 + 0.35 * h2);
  float ang = -0.35 - 0.5 * h0 + (h1 > 0.5 ? 3.14159 : 0.0);
  vec2 dir = vec2(cos(ang), sin(ang));
  vec2 head = p0 + dir * a * 0.9;
  float len = 0.18 * smoothstep(0.0, 0.25, a);
  vec2 d = uv - head;
  float along = -dot(d, dir);
  float across = abs(d.x * dir.y - d.y * dir.x);
  float px = 1.5 / iResolution.y;
  float tail = smoothstep(len, 0.0, along) * step(-px, along);
  float w = exp(-across * across / (px * px));
  float fade = smoothstep(0.0, 0.15, a) * smoothstep(1.0, 0.7, a);
  return vec3(0.85, 0.92, 1.00) * w * tail * tail * fade * 1.4;
}
vec3 ofAurora(vec3 ro, vec3 rd, float tg) {
  float r0 = PLANET_R + AUR_LOW, r1 = PLANET_R + AUR_HIGH;
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r1 * r1;
  float hh = b * b - c;
  if (hh < 0.0) return vec3(0.0);
  float ta = max(-b - sqrt(hh), 0.0);
  float tb = -b + sqrt(hh);
  if (tg > 0.0) tb = min(tb, tg);
  if (tb <= ta) return vec3(0.0);
  float dt = (tb - ta) / 56.0;
  float t = ta + dt * fract(sin(dot(rd, vec3(127.1, 311.7, 74.7)) * 1000.0) * 43758.5);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 56; i++) {
    vec3 p = ro + rd * t;
    float hn = (length(p) - r0) / (r1 - r0);
    vec2 s = p.xz * 55.0;
    float n = ofFbm(s * 0.5 + vec2(0.0, iTime * 0.015) + 0.8 * vec2(ofFbm(s * 0.25 + iTime * 0.01), ofFbm(s * 0.25 + 4.0)));
    float d = n - 0.52;
    float cur = exp(-d * d / 0.0012);
    float rays = 0.40 + 0.60 * ofFbm(s * vec2(2.5, 2.5) + vec2(iTime * 0.08, 0.0));
    float prof = smoothstep(0.0, 0.30, hn) * exp(-max(hn, 0.0) * 2.2);
    vec3 col = mix(vec3(0.15, 1.00, 0.45), vec3(0.40, 0.18, 0.32), smoothstep(0.40, 0.95, hn));
    acc += col * cur * rays * prof * dt * smoothstep(0.07, 0.13, t);
    t += dt;
  }
  acc *= AURORA_GAIN * 80.0;
  return (1.0 - exp(-acc * 1.8)) * 0.62;
}
float ofLightning(vec2 q) {
  vec2 g = q * 0.025;
  vec2 id = floor(g), f = fract(g);
  float e = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = id + vec2(float(i), float(j));
      if (ofHash1(c, 7.0) > 0.55) continue;
      float tt = iTime * 2.5 + ofHash1(c, 8.0) * 50.0;
      float k = floor(tt), fr = fract(tt);
      if (ofHash1(c + vec2(k * 13.0, k * 7.0), 9.0) < 1.0 - LIGHTNING_RATE) continue;
      float pulse = exp(-fr * 14.0) + 0.6 * exp(-max(fr - 0.12, 0.0) * 20.0) * step(0.12, fr);
      vec2 o = vec2(ofHash1(c + vec2(k, 0.0), 10.0), ofHash1(c + vec2(0.0, k), 11.0));
      vec2 dv = f - vec2(float(i), float(j)) - (0.25 + 0.5 * o);
      float r2 = dot(dv, dv);
      e += pulse * (exp(-r2 / 0.10) * 0.7 + exp(-r2 / 0.02) * 0.6);
    }
  }
  return e;
}
vec3 ofCloudDeck(vec3 ro, vec3 rd, float t, float xs) {
  vec3 p = ro + rd * t;
  vec3 n = normalize(p);
  vec2 q = ofSpin(p).xz * CLOUD_SCALE;
  float fq = length(fwidth(q));
  float far = smoothstep(0.03, 0.15, t);
  float day = 1.0 - smoothstep(0.0, 0.55, xs);
  vec2 g = q * 0.022;
  float land = smoothstep(0.42, 0.58, ofFbm(g + 0.8 * vec2(ofFbm(g * 2.0 + 3.0), ofFbm(g * 2.0 + 8.0))));
  float tone = ofFbm(q * 0.05 + 17.0);
  vec3 sea = mix(vec3(0.12, 0.11, 0.14), vec3(0.30, 0.35, 0.46), day);
  vec3 earth = mix(vec3(0.19, 0.15, 0.16), vec3(0.40, 0.38, 0.43), day);
  vec3 col = mix(sea, earth, land) * (0.75 + 0.50 * tone);
  col *= 0.40 + 0.60 * far;
  vec2 w = vec2(ofFbm(q * 0.04 + 1.0), ofFbm(q * 0.04 + 6.0));
  float st = smoothstep(0.50, 0.72, ofFbm(q * 0.10 + w * 3.0)) * smoothstep(0.30, 0.70, ofFbm(q * 0.6 + 2.0));
  float field = smoothstep(0.50, 0.64, ofFbm(q * 0.02 + 11.0));
  float sp = field * smoothstep(0.58, 0.72, ofFbm(q * 1.4 + vec2(ofFbm(q * 0.5), ofFbm(q * 0.5 + 5.0))));
  float cl = clamp(st * 0.7 + sp * 0.8, 0.0, 1.0);
  vec3 ccol = mix(vec3(0.30, 0.28, 0.31), vec3(0.62, 0.66, 0.74), day) * (0.40 + 0.60 * far);
  col = mix(col, ccol, cl * 0.85);
  float zone = smoothstep(0.12, 0.28, xs) * (1.0 - smoothstep(0.42, 0.58, xs)) * smoothstep(0.04, 0.08, t);
  if (zone > 0.0) {
    vec4 tv = ofMarchTowers(ro, rd, t, normalize(vec3(-1.0, 0.06, 0.35)));
    col = col * (1.0 - tv.a * zone) + tv.rgb * zone;
  }
  float graze = 1.0 - clamp(dot(n, -rd), 0.0, 1.0);
  float hz = pow(smoothstep(0.72, 0.99, graze), 1.6);
  float glare = 1.0 - smoothstep(0.0, 0.40, xs);
  hz = max(hz, pow(smoothstep(0.55, 0.99, graze), 2.2) * glare);
  vec3 hcol = mix(vec3(0.30, 0.45, 0.60), vec3(0.88, 0.92, 0.98), day);
  hcol = mix(hcol, vec3(1.00, 0.62, 0.35), ofSunrise() * (1.0 - smoothstep(0.0, 0.35, xs)) * 0.55);
  col = mix(col, hcol, hz * (0.25 + 0.75 * day));
  col += vec3(0.95, 0.97, 1.00) * cl * hz * day * 0.6;
  col *= 0.08 + 0.92 * ofNightFade(xs);
  float night = smoothstep(0.38, 0.62, xs);
  float town = smoothstep(0.47, 0.63, ofFbm(q * 0.04 + 50.0)) * land;
  if (night * town > 0.0) {
    float lt = ofPointLights(q * 0.30, 0.30 * town, fq * 0.30) + 0.3 * ofPointLights(q * 0.75 + 9.0, 0.20 * town, fq * 0.75);
    lt *= (1.0 - 0.85 * cl) * (1.0 - hz) * (1.0 - smoothstep(0.08, 0.15, t) * 0.7);
    col += vec3(1.00, 0.62, 0.28) * lt * night * CITY_GAIN;
  }
  float storm = night * smoothstep(0.1, 0.7, field + st * 0.5);
  if (storm > 0.0) {
    float lg = ofLightning(q);
    col += vec3(0.60, 0.70, 1.00) * lg * storm * (0.5 + 0.5 * cl) * (1.0 - hz) * LIGHTNING_GAIN * 0.9;
  }
  return col;
}
vec3 shade(vec2 uv, vec2 p, float t) {
  vec2 fragCoord = uv * iResolution.xy;
  vec2 suv = (2.0 * fragCoord - iResolution.xy) / iResolution.y;
  float xs = fragCoord.x / iResolution.x;
  float cr = cos(CAM_ROLL), sr = sin(CAM_ROLL);
  suv = mat2(cr, sr, -sr, cr) * suv;
  vec3 ro = vec3(0.0, PLANET_R + CAM_ALT, 0.0);
  float cp = cos(CAM_PITCH), sp = sin(CAM_PITCH);
  vec3 rd = normalize(vec3(suv, FOCAL));
  rd = vec3(rd.x, rd.y * cp + rd.z * sp, -rd.y * sp + rd.z * cp);
  float b = dot(ro, rd);
  float hgt = length(ro - rd * b) - PLANET_R;
  float px = 0.18 * 2.0 / (iResolution.y * FOCAL);
  vec3 col = ofAtmosphere(ro, rd, xs);
  float sky = smoothstep(0.08, 0.30, suv.y) * (1.0 - smoothstep(0.0, 0.25, length(col)));
  col += (ofStars(rd) + ofMeteor(suv)) * sky;
  float th = ofHitSphere(ro, rd, PLANET_R);
  if (th > 0.0) col = mix(ofCloudDeck(ro, rd, th, xs), col, smoothstep(-2.5 * px, 0.0, hgt));
  vec2 sd = suv - vec2(-2.05, 0.24);
  float glow = exp(-length(sd * vec2(0.55, 2.2)) * 3.0) * 0.9 + exp(-length(sd * vec2(1.0, 3.0)) * 9.0) * 0.8;
  col += vec3(1.00, 0.55, 0.22) * glow * ofSunrise() * ((th > 0.0) ? 0.45 : 1.0);
  float aur = smoothstep(0.50, 0.80, xs);
  if (aur > 0.0) col += ofAurora(ro, rd, th) * aur * ((th > 0.0) ? smoothstep(0.0, 0.0012, -hgt) : smoothstep(0.0003, 0.0025, hgt));
  return clamp(col, 0.0, 1.0);
}
#undef iTime
#undef iResolution`,

  /**
   * Neonwave sunrise (CC0, Shadertoy; owner, 2026-11-11, "do this one as well"): flying low over layered violet hills
   * toward a horizon glow, under stars and a striped moon. Ported as written; its value noise is named nwNoise to keep
   * apart from the shared one, and with no music (iChannel0) the moon's spectrum reads silent.
   */
  neonwave: /* glsl */ `
#define RESOLUTION    uRes
#define TIME          uTime
#define PI            3.141592654
#define TAU           (2.0*PI)
#define SHOW_FFT
const vec4 hsv2rgb_K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + hsv2rgb_K.xyz) * 6.0 - hsv2rgb_K.www);
  return c.z * mix(hsv2rgb_K.xxx, clamp(p - hsv2rgb_K.xxx, 0.0, 1.0), c.y);
}
#define HSV2RGB(c)  (c.z * mix(hsv2rgb_K.xxx, clamp(abs(fract(c.xxx + hsv2rgb_K.xyz) * 6.0 - hsv2rgb_K.www) - hsv2rgb_K.xxx, 0.0, 1.0), c.y))
vec4 alphaBlend(vec4 back, vec4 front) {
  float w = front.w + back.w*(1.0-front.w);
  vec3 xyz = (front.xyz*front.w + back.xyz*back.w*(1.0-front.w))/w;
  return w > 0.0 ? vec4(xyz, w) : vec4(0.0);
}
vec3 alphaBlend(vec3 back, vec4 front) { return mix(back, front.xyz, front.w); }
float tanh_approx(float x) {
  float x2 = x*x;
  return clamp(x*(27.0 + x2)/(27.0+9.0*x2), -1.0, 1.0);
}
float hash(float co) { return fract(sin(co*12.9898) * 13758.5453); }
float hash(vec2 p) {
  float a = dot (p, vec2 (127.1, 311.7));
  return fract(sin(a)*43758.5453123);
}
float nwNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f*f*(3.0-2.0*f);
  float a = hash(i + vec2(0.0,0.0));
  float b = hash(i + vec2(1.0,0.0));
  float c = hash(i + vec2(0.0,1.0));
  float d = hash(i + vec2(1.0,1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
vec2 raySphere(vec3 ro, vec3 rd, vec4 sph) {
  vec3 oc = ro - sph.xyz;
  float b = dot( oc, rd );
  float c = dot( oc, oc ) - sph.w*sph.w;
  float h = b*b - c;
  if( h<0.0 ) return vec2(-1.0);
  h = sqrt( h );
  return vec2(-b - h, -b + h);
}
float mod1(inout float p, float size) {
  float halfsize = size*0.5;
  float c = floor((p + halfsize)/size);
  p = mod(p + halfsize, size) - halfsize;
  return c;
}
vec2 mod2(inout vec2 p, vec2 size) {
  vec2 c = floor((p + size*0.5)/size);
  p = mod(p + size*0.5,size) - size*0.5;
  return c;
}
vec2 hash2(vec2 p) {
  p = vec2(dot (p, vec2 (127.1, 311.7)), dot (p, vec2 (269.5, 183.3)));
  return fract(sin(p)*43758.5453123);
}
float hifbm(vec2 p) {
  float sum = 0.0;
  float a   = 1.0;
  for (int i = 0; i < 5; ++i) { sum += a*nwNoise(p); a *= 0.5; p *= 2.0; }
  return sum;
}
float lofbm(vec2 p) {
  float sum = 0.0;
  float a   = 1.0;
  for (int i = 0; i < 2; ++i) { sum += a*nwNoise(p); a *= 0.5; p *= 2.0; }
  return sum;
}
float hiheight(vec2 p) { return hifbm(p)-1.8; }
float loheight(vec2 p) { return lofbm(p)-2.15; }
vec4 plane(vec3 ro, vec3 rd, vec3 pp, vec3 npp, vec3 off, float n) {
  vec2 p = (pp-off*2.0*vec3(1.0, 1.0, 0.0)).xy;
  const vec2 stp = vec2(0.5, 0.33);
  float he    = hiheight(vec2(p.x, pp.z)*stp);
  float lohe  = loheight(vec2(p.x, pp.z)*stp);
  float d = p.y-he;
  float lod = p.y - lohe;
  float aa = distance(pp, npp)*sqrt(1.0/3.0);
  float t = smoothstep(aa, -aa, d);
  float df = exp(-0.1*(distance(ro, pp)-2.));
  vec3 acol = hsv2rgb(vec3(mix(0.9, 0.6, df), 0.9, mix(1.0, 0.0, df)));
  vec3 gcol = hsv2rgb(vec3(0.6, 0.5, tanh_approx(exp(-mix(2.0, 8.0, df)*lod))));
  vec3 col = vec3(0.0);
  col += acol;
  col += 0.5*gcol;
  return vec4(col, t);
}
vec3 stars(vec2 sp, float hh) {
  const vec3 scol0 = HSV2RGB(vec3(0.85, 0.8, 1.0));
  const vec3 scol1 = HSV2RGB(vec3(0.65, 0.5, 1.0));
  vec3 col = vec3(0.0);
  const float m = 6.0;
  for (float i = 0.0; i < m; ++i) {
    vec2 pp = sp+0.5*i;
    float s = i/(m-1.0);
    vec2 dim  = vec2(mix(0.05, 0.003, s)*PI);
    vec2 np = mod2(pp, dim);
    vec2 h = hash2(np+127.0+i);
    vec2 o = -1.0+2.0*h;
    float y = sin(sp.x);
    pp += o*dim*0.5;
    pp.y *= y;
    float l = length(pp);
    float h1 = fract(h.x*1667.0);
    float h2 = fract(h.x*1887.0);
    float h3 = fract(h.x*2997.0);
    vec3 scol = mix(8.0*h2, 0.25*h2*h2, s)*mix(scol0, scol1, h1*h1);
    vec3 ccol = col + exp(-(mix(6000.0, 2000.0, hh)/mix(2.0, 0.25, s))*max(l-0.001, 0.0))*scol;
    ccol *= mix(0.125, 1.0, smoothstep(1.0, 0.99, sin(0.25*TIME+TAU*h.y)));
    col = h3 < y ? ccol : col;
  }
  return col;
}
vec3 toSpherical(vec3 p) {
  float r   = length(p);
  float t   = acos(p.z/r);
  float ph  = atan(p.y, p.x);
  return vec3(r, t, ph);
}
const vec3 lpos   = 1E6*vec3(0., -0.15, 1.0);
const vec3 ldir   = normalize(lpos);
vec4 moon(vec3 ro, vec3 rd) {
  const vec4 mdim   = vec4(1E5*vec3(0., 0.4, 1.0), 20000.0);
  const vec3 mcol0  = HSV2RGB(vec3(0.75, 0.7, 1.0));
  const vec3 mcol3  = HSV2RGB(vec3(0.75, 0.55, 1.0));
  vec2 md     = raySphere(ro, rd, mdim);
  vec3 mpos   = ro + rd*md.x;
  vec3 mnor   = normalize(mpos-mdim.xyz);
  float mdif  = max(dot(ldir, mnor), 0.0);
  float mf    = smoothstep(0.0, 10000.0, md.y - md.x);
  float mfre  = 1.0+dot(rd, mnor);
  float imfre = 1.0-mfre;
  vec3 col = vec3(0.0);
  col += mdif*mcol0*4.0;
#if defined(SHOW_FFT)
  vec3 fcol = vec3(0.0);
  vec2 msp    = toSpherical(-mnor.zxy).yz;
  vec2 omsp   = msp;
  float msf   = sin(msp.x);
  msp.x       -= PI*0.5;
  const float mszy = (TAU/(4.0))*0.125;
  float msny  = mod1(msp.y, mszy);
  msp.y *= msf;
  const int limit = 1;
  for (int i = -limit; i <= limit; ++i) {
    vec2 pp     = msp+vec2(0.0, mszy*float(i));
    float d0    = abs(pp.y);
    // No music here: the spectrum the original reads from iChannel0 is silent.
    float fft   = 0.0;
    float d1    = length(pp)-0.05*fft;
    float h     =mix(0.66, 0.99, fft);
    vec3 mcol1  = hsv2rgb(vec3(h, 0.55, 1.0));
    vec3 mcol2  = hsv2rgb(vec3(h, 0.85, 1.0));
    fcol += mcol1*0.5*tanh_approx(0.0025/max(d0, 0.0))*imfre*pow(msf, mix(100.0, 10.0, fft));
    fcol += mcol2*5.0*tanh_approx(0.00025/(max(d1, 0.0)*max(d1, 0.0)))*imfre*msf;
  }
  float d0   = abs(msp.x);
  fcol += mcol3*0.5*tanh_approx(0.0025/max(d0, 0.0))*imfre;
  const float start = 18.0;
  col += fcol*smoothstep(start, start+6.0+2.0*abs(omsp.y), TIME);
#endif
  return vec4(col, mf);
}
vec3 skyColor(vec3 ro, vec3 rd) {
  const vec3 acol   = HSV2RGB(vec3(0.6, 0.9, 0.075));
  const vec3 lcol   = HSV2RGB(vec3(0.75, 0.8, 1.0));
  vec2 sp     = toSpherical(rd.xzy).yz;
  float lf    = pow(max(dot(ldir, rd), 0.0), 80.0);
  float li    = 0.02*mix(1.0, 10.0, lf)/(abs((rd.y+0.055))+0.025);
  float lz    = step(-0.055, rd.y);
  vec4 mcol   = moon(ro, rd);
  vec3 col = vec3(0.0);
  col += stars(sp, 0.25)*smoothstep(0.5, 0.0, li)*lz;
  col  = mix(col, mcol.xyz, mcol.w);
  col += smoothstep(-0.4, 0.0, (sp.x-PI*0.5))*acol;
  col += tanh(lcol*li);
  return col;
}
vec3 color(vec3 ww, vec3 uu, vec3 vv, vec3 ro, vec2 p) {
  vec2 np = p + 2.0/RESOLUTION.y;
  float rdd = 2.0;
  vec3 rd = normalize(p.x*uu + p.y*vv + rdd*ww);
  vec3 nrd = normalize(np.x*uu + np.y*vv + rdd*ww);
  const float planeDist = 1.0;
  const int furthest = 12;
  const int fadeFrom = max(furthest-2, 0);
  const float fadeDist = planeDist*float(fadeFrom);
  const float maxDist  = planeDist*float(furthest);
  float nz = floor(ro.z / planeDist);
  vec3 skyCol = skyColor(ro, rd);
  vec4 acol = vec4(0.0);
  const float cutOff = 0.95;
  for (int i = 1; i <= furthest; ++i) {
    float pz = planeDist*nz + planeDist*float(i);
    float pd = (pz - ro.z)/rd.z;
    vec3 pp = ro + rd*pd;
    if (pp.y < 0. && pd > 0.0 && acol.w < cutOff) {
      vec3 npp = ro + nrd*pd;
      vec3 off = vec3(0.0);
      vec4 pcol = plane(ro, rd, pp, npp, off, nz+float(i));
      float fadeIn = smoothstep(maxDist, fadeDist, pd);
      pcol.xyz = mix(skyCol, pcol.xyz, fadeIn);
      pcol = clamp(pcol, 0.0, 1.0);
      acol = alphaBlend(pcol, acol);
    } else {
      acol.w = acol.w > cutOff ? 1.0 : acol.w;
      break;
    }
  }
  return alphaBlend(skyCol, acol);
}
vec3 effect(vec2 p, vec2 q) {
  float tm= TIME*0.25;
  vec3 ro = vec3(0.0, 0.0, tm);
  vec3 dro= normalize(vec3(0.0, 0.09, 1.0));
  vec3 ww = normalize(dro);
  vec3 uu = normalize(cross(normalize(vec3(0.0,1.0,0.0)), ww));
  vec3 vv = normalize(cross(ww, uu));
  return color(ww, uu, vv, ro, p);
}
float sRGB(float t) { return mix(1.055*pow(t, 1./2.4) - 0.055, 12.92*t, step(t, 0.0031308)); }
vec3 sRGB(in vec3 c) { return vec3 (sRGB(c.x), sRGB(c.y), sRGB(c.z)); }
vec3 aces_approx(vec3 v) {
  v = max(v, 0.0);
  v *= 0.6;
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((v*(a*v+b))/(v*(c*v+d)+e), 0.0, 1.0);
}
vec3 shade(vec2 uv, vec2 p, float t) {
  vec2 q = uv;
  vec2 pp = -1. + 2. * q;
  pp.x *= RESOLUTION.x/RESOLUTION.y;
  vec3 col = effect(pp, q);
  col *= smoothstep(0.0, 8.0, TIME-abs(q.y));
  col = aces_approx(col);
  return sRGB(col);
}
#undef RESOLUTION
#undef TIME`,

  /** Threads of light that drift across the card like silk caught in a breeze. */
  silk: /* glsl */ `
vec3 shade(vec2 uv, vec2 p, float t) {
  float lift = (uMouse.y - 0.5) * 0.18;
  vec3 col = mix(vec3(0.05, 0.02, 0.08), vec3(0.16, 0.04, 0.12), uv.y);
  float glow = 0.0;
  vec3 tint = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    float fi = float(i);
    float y = 0.5 + lift * (fi - 4.0) * 0.2 + (fi - 4.0) * 0.045
      + 0.16 * sin(uv.x * (2.2 + fi * 0.35) + t * (0.18 + 0.03 * fi) + fi * 1.7)
      + 0.05 * sin(uv.x * (7.0 + fi) - t * 0.3 + fi);
    float line = 0.0016 / (abs(uv.y - y) + 0.0016);
    vec3 c = 0.5 + 0.5 * cos(6.2831 * (fi / 9.0 * 0.6 + vec3(0.0, 0.18, 0.40)) + t * 0.05);
    tint += c * line * (0.10 + 0.012 * fi);
    glow += line * 0.02;
  }
  col += tint * 1.3 + vec3(1.0, 0.7, 0.8) * glow;
  return col;
}`,
};

/** CSS gradients for the picker swatches and for the card until the first frame (and where WebGL2 is missing). */
export const SHADER_FALLBACKS: Readonly<Record<ShaderFieldId, string>> = {
  aurora: 'radial-gradient(ellipse 120% 60% at 30% 55%, rgba(30,240,140,.55), transparent 70%), radial-gradient(ellipse 90% 50% at 75% 45%, rgba(140,70,240,.5), transparent 70%), linear-gradient(#03060f, #0a1830)',
  liquid: 'radial-gradient(circle at 25% 75%, #c72e8d, transparent 55%), radial-gradient(circle at 80% 25%, #1ad0e6, transparent 55%), #0a0c38',
  nebula: 'radial-gradient(ellipse 55% 60% at 62% 45%, rgba(220,50,150,.6), transparent 70%), radial-gradient(ellipse 80% 70% at 30% 60%, rgba(120,40,140,.55), transparent 70%), #1a0820',
  orbit: 'radial-gradient(ellipse 60% 40% at 0% 45%, rgba(255,140,60,.75), transparent 70%), radial-gradient(ellipse 160% 70% at 50% 120%, #4a6a8c 0 45%, #1d3a6a 52%, transparent 60%), linear-gradient(#01030a, #050c1e)',
  neonwave: 'radial-gradient(ellipse 70% 30% at 50% 52%, rgba(200,90,255,.75), transparent 70%), linear-gradient(to bottom, #04030f 0 50%, #3a0a5c 52%, #12052a 70%, #05020c)',
  silk: 'repeating-linear-gradient(172deg, transparent 0 7px, rgba(255,150,190,.5) 7px 8px, transparent 8px 15px), linear-gradient(#0d0414, #2a0a20)',
};

/** One triangle that covers the canvas; no buffers. */
export const SHADER_FIELD_VERT = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** The full fragment shader for one background: the uniforms, the shared noise, its `shade()` and a dithered output. */
export function shaderFieldFragment(id: ShaderFieldId): string {
  return /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform vec2 uMouse;
uniform float uTime;
out vec4 outColor;
${SHADER_COMMON}
${HERO_SHADERS[id]}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);
  vec3 col = shade(uv, p, uTime);
  // A hair of dither, so the long gradients never band.
  col += (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
}
