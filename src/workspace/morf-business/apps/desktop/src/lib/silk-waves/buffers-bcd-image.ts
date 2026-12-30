/**
 * Silk Waves, Buffers B, C, D and the Image pass. MIT License; the notice is in passes.ts COMMON.
 * B: the ribbon's projected vertices and each flake's sprite. C: where each ribbon line crosses each pixel column, and
 * which flakes touch each tile. D: the ribbon added up per pixel, and a quarter-size glare source. Image: the sky, the
 * tone map, the glare and the flakes.
 */

export const BUFFER_B = String.raw`
vec4 ribbon_vertex(ivec2 grid) {
    vec2 uv = vec2(grid >> 3) + vec2(grid & 7) * (16.0 / 127.0);
    vec3 p, along, across;
    surface(iChannel0, uv, 38, p, along, across);
    vec4 clip = clip_of(p);
    vec3 scale = vec3(kFocalX, kFocalY, -1.0002);
    vec3 normal = cross(across * scale, along * scale);
    float distance_ = length(clip.xyz);
    float facing = abs(dot(clip.xyz, normal)) / distance_;
    Mood m = stored_mood(iChannel0);
    float k = facing / distance_ * m.density;
    float cosine = facing / max(length(normal), 1e-12);
    vec3 pixel = to_pixel(p, iResolution.xy);
    return vec4(pixel.xy, k, cosine * k);
}

vec4 flake_item(int id, int item) {
    ivec2 slot = ivec2(id & 63, id >> 6);
    vec4 place = texelFetch(iChannel0, slot + ivec2(0, kFlakeRow), 0);
    vec4 motion = texelFetch(iChannel0, slot + ivec2(0, kFlakeRow + 32), 0);
    vec4 q = normalize(texelFetch(iChannel0, slot + ivec2(0, kFlakeRow + 64), 0));
    vec3 p = place.xyz, toward = kEye - p;
    float d = length(toward);
    vec3 eye = toward / d;
    float near_ = clamp((d - kFocus.y) / (kFocus.x - kFocus.y), 0.0, 1.0), far_ = clamp((d - kFocus.z) / (kFocus.w - kFocus.z), 0.0, 1.0);
    float near_blur = pow(near_, 2.5), far_blur = pow(far_, 1.8);
    Mood m = stored_mood(iChannel0);
    float size = mix(mix(m.flake, 0.077, near_blur), 0.87, far_blur);
    float angle = 2.0 * atan(size / d) / 0.925;
    float facing_camera = clamp((d - kFocus.z + 0.4) / 0.2, 0.0, 1.0);
    vec4 turned = normalize(mix(q, vec4(0.0, 0.0, 0.0, 1.0), clamp(angle * 13.2 + near_blur * 0.72 + facing_camera, 0.0, 1.0)));
    vec3 face = rotate(q, vec3(0.0, 0.0, 1.0));
    float age = place.w;
    vec3 edge = clamp(5.0 * min(p - kBoundsLow, kBoundsHigh - p), 0.0, 1.0);
    vec3 fade = edge * edge * (3.0 - 2.0 * edge);
    float shell = 1.0 + clamp((d - kFocus.z + 0.2) / 0.2, 0.0, 1.0) - clamp((d - kFocus.z + 0.6) / 0.2, 0.0, 1.0);
    float common_ = min(age, 0.02) * 50.0 * (1.0 - max(age - 0.94, 0.0) / 0.06) * shell
                  * (1.0 - clamp(far_ * angle * 13.9, 0.0, 1.0)) * (1.0 - clamp(near_ * angle * 6.24, 0.0, 1.0)) * fade.x * fade.y * fade.z;
    float sprite_alpha = (1.0 - pow(clamp(1.0 - abs(dot(eye, rotate(turned, vec3(0.0, 0.0, 1.0)))), 0.0, 1.0), 4.0 / 3.0)) * common_;
    float halo_alpha = (1.0 - pow(clamp(1.0 - abs(eye.z), 0.0, 1.0), 4.0 / 3.0)) * common_;
    float highlight = pow(abs(dot(face, normalize(normalize(kLamp - p) + eye))), 35.0);
    float side = size * kFocalY * output_scale(iResolution.xy).y * 0.5 * iResolution.y / max(d, 0.1);
    float grow = max(2.0 / max(side, 1e-4), 1.0);
    float sprite_size = size * grow, sprite_gain = sprite_alpha / (grow * grow) * GLITTER;
    float halo_size = size * 5.4 * highlight;
    vec3 halo = halo_alpha * (1.0 - exp(-0.039 * highlight * 75.0 * film_tint(face))) * 0.16 * GLITTER;
    bool alive = motion.w != 0.0;
    bool sprite_on = alive && sprite_gain > 0.1 / 255.0, halo_on = alive && max(halo.r, max(halo.g, halo.b)) > 0.1 / 255.0;
    if (item == 1) return vec4(p, sprite_size);
    if (item == 2) return turned;
    if (item == 3) return vec4(face, sprite_on ? sprite_gain : 0.0);
    if (item == 4) return vec4(halo, halo_on ? halo_size : 0.0);
    if (item == 5) return vec4(clamp(near_blur + far_blur, 0.0, 1.0), mix(0.85, 3.8, near_blur), 0.0, 0.0);
    vec4 rect = vec4(1e9, 1e9, -1e9, -1e9);
    vec3 x_axis = rotate(turned, vec3(1.0, 0.0, 0.0)), y_axis = rotate(turned, vec3(0.0, 1.0, 0.0));
    for (int corner = 0; corner < 8; ++corner) {
        vec2 c = vec2(corner & 1, (corner >> 1) & 1) - 0.5;
        bool halo_corner = corner >= 4;
        if (halo_corner ? !halo_on : !sprite_on)
            continue;
        vec3 point = halo_corner ? p + halo_size * vec3(c, 0.0) : p + sprite_size * (c.x * x_axis + c.y * y_axis);
        vec3 pixel = to_pixel(point - kEye, iResolution.xy);
        if (pixel.z < 0.1)
            return vec4(1e9, 1e9, -1e9, -1e9);
        rect = vec4(min(rect.xy, pixel.xy), max(rect.zw, pixel.xy));
    }
    return rect;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    ivec2 texel = ivec2(fragCoord);
    fragColor = vec4(0.0);
    if (texel.x < 128 && texel.y < 128)
        fragColor = ribbon_vertex(texel);
    else if (texel.x >= kFlakeX && texel.x < kFlakeX + 64 && texel.y < 192)
        fragColor = flake_item((texel.x - kFlakeX) + 64 * (texel.y & 31), texel.y >> 5);
}
`;

export const BUFFER_C = String.raw`
vec4 ribbon_vertex(int along, int line) { return texelFetch(iChannel0, ivec2(along, line), 0); }

vec4 crossing(int line, float x, int n) {
    int found = 0;
    vec4 a = ribbon_vertex(0, line);
    for (int i = 0; i < 127; ++i) {
        vec4 b = ribbon_vertex(i + 1, line);
        if ((a.x <= x) != (b.x <= x)) {
            if (found == n) {
                float t = (x - a.x) / (b.x - a.x);
                vec4 c = mix(a, b, t);
                return vec4(c.y, c.z, c.w, float(i) + t);
            }
            ++found;
        }
        a = b;
    }
    return vec4(-1e9, 0.0, 0.0, -1.0);
}

vec4 group_bounds(int g, float x) {
    vec2 bounds = vec2(1e9, -1e9);
    for (int line = 16 * g; line <= min(16 * g + 16, 127); ++line) {
        vec4 a = ribbon_vertex(0, line);
        for (int i = 0; i < 127; ++i) {
            vec4 b = ribbon_vertex(i + 1, line);
            if ((a.x <= x) != (b.x <= x)) {
                float y = mix(a.y, b.y, (x - a.x) / (b.x - a.x));
                bounds = vec2(min(bounds.x, y), max(bounds.y, y));
            }
            a = b;
        }
    }
    return vec4(bounds, 0.0, 0.0);
}

vec4 tile_flakes(ivec2 tile, int k, int size) {
    vec4 ids = vec4(-1.0);
    vec4 box = vec4(vec2(tile * size), vec2(tile * size + size));
    int found = 0;
    for (int id = 0; id < 2048; ++id) {
        vec4 rect = texelFetch(iChannel0, flake_texel(id, 0), 0);
        if (rect.x <= box.z && rect.z >= box.x && rect.y <= box.w && rect.w >= box.y) {
            int n = found - 4 * k;
            if (n >= 0)
                ids[n] = float(id);
            if (++found >= 4 * k + 4)
                break;
        }
    }
    return ids;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    ivec2 texel = ivec2(fragCoord);
    int slots = crossing_slots(iResolution.xy), bins = bin_row(iResolution.xy);
    int size = tile_size(iResolution.xy);
    ivec2 tiles = (ivec2(iResolution.xy) + size - 1) / size;
    fragColor = vec4(0.0);
    if (texel.y < 128 * slots)
        fragColor = crossing(texel.y / slots, fragCoord.x, texel.y % slots);
    else if (texel.y < bins)
        fragColor = group_bounds(texel.y - 128 * slots, fragCoord.x);
    else if (texel.y < bins + tiles.y && texel.x < tiles.x * kBinTexels)
        fragColor = tile_flakes(ivec2(texel.x / kBinTexels, texel.y - bins), texel.x % kBinTexels, size);
}
`;

export const BUFFER_D = String.raw`
vec4 crossing(int line, int slot, int slots, int column) { return texelFetch(iChannel0, ivec2(column, line * slots + slot), 0); }

float strip_light(vec4 a, vec4 b, float y, float strip, Mood m) {
    if (y < min(a.x, b.x) || y >= max(a.x, b.x))
        return 0.0;
    float t = (y - a.x) / (b.x - a.x);
    vec4 c = mix(a, b, t);
    return rim(c.w) * rim(strip + t) * (m.brightness * c.y * line_level(c.y) + m.sheen * c.y * sheen_level(c.z));
}

float ribbon_light(vec2 fragCoord, Mood m) {
    int column = int(fragCoord.x), slots = crossing_slots(iResolution.xy);
    float y = iResolution.y - fragCoord.y;
    float light = 0.0;
    for (int g = 0; g < 8; ++g) {
        vec2 bounds = texelFetch(iChannel0, ivec2(column, 128 * slots + g), 0).xy;
        if (y < bounds.x || y > bounds.y)
            continue;
        for (int strip = 16 * g; strip < min(16 * g + 16, 127); ++strip) {
            vec4 a0 = crossing(strip, 0, slots, column), b0 = crossing(strip + 1, 0, slots, column);
            vec4 a1 = vec4(0.0, 0.0, 0.0, -1.0), b1 = a1;
            if (slots == 2) {
                a1 = crossing(strip, 1, slots, column);
                b1 = crossing(strip + 1, 1, slots, column);
            }
            int na = int(a0.w >= 0.0) + int(a1.w >= 0.0), nb = int(b0.w >= 0.0) + int(b1.w >= 0.0);
            float s = float(strip);
            if (na == nb) {
                if (na >= 1 && abs(a0.w - b0.w) < 16.0) light += strip_light(a0, b0, y, s, m);
                if (na == 2 && abs(a1.w - b1.w) < 16.0) light += strip_light(a1, b1, y, s, m);
            } else if (na == 1 && nb == 2) {
                vec4 b = abs(a0.w - b0.w) <= abs(a0.w - b1.w) ? b0 : b1;
                if (abs(a0.w - b.w) < 16.0) light += strip_light(a0, b, y, s, m);
            } else if (na == 2 && nb == 1) {
                vec4 a = abs(a0.w - b0.w) <= abs(a1.w - b0.w) ? a0 : a1;
                if (abs(a.w - b0.w) < 16.0) light += strip_light(a, b0, y, s, m);
            }
        }
    }
    return light * mix(0.847, 0.925, fragCoord.x / iResolution.x) * WAVES;
}

vec3 glare(vec2 fragCoord, ivec2 size, Mood m) {
    vec2 uv = vec2(fragCoord.x, float(size.y) - fragCoord.y) / vec2(size);
    vec2 texel = 1.0 / iResolution.xy;
    vec3 base = sky(frame_uv(uv, iResolution.xy), m);
    vec3 sum = vec3(0.0);
    for (int y = -2; y <= 1; ++y)
        for (int x = -2; x <= 1; ++x) {
            vec2 tap = uv + (vec2(x, y) * 2.0 + 1.0) * texel;
            float light = texture(iChannel1, vec2(tap.x, 1.0 - tap.y)).x;
            sum += max(tone(base + light, m) - 1.0, 0.0);
        }
    return sum / 16.0;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    Mood m = stored_mood(iChannel2);
    ivec2 size = max((ivec2(iResolution.xy) * 25 + 50) / 100, ivec2(1));
    fragColor = vec4(ribbon_light(fragCoord, m), 0.0, 0.0, 0.0);
    if (int(fragCoord.x) < size.x && int(fragCoord.y) < size.y)
        fragColor.yzw = glare(fragCoord, size, m);
}
`;

export const IMAGE = String.raw`
vec3 glow(vec2 uv, ivec2 size) {
    vec2 texel = 1.0 / vec2(size), region = vec2(size) / iResolution.xy;
    vec3 near = vec3(0.0), far = vec3(0.0);
    for (int i = 0; i < 9; ++i) {
        vec2 offset = i == 0 ? vec2(0.0)
                    : i < 5 ? vec2((i & 1) != 0 ? 1.06 : -1.06, (i & 2) != 0 ? 1.06 : -1.06)
                    : vec2(i == 5 ? 4.0 : i == 6 ? -4.0 : 0.0, i == 7 ? 4.0 : i == 8 ? -4.0 : 0.0);
        vec2 tap = clamp(uv + offset * texel, 0.5 * texel, 1.0 - 0.5 * texel);
        vec3 v = texture(iChannel3, vec2(tap.x, 1.0 - tap.y) * region).yzw;
        if (i < 5) near += v; else far += v;
    }
    return near * 0.25 + far * 0.1;
}

vec3 flake(int id, vec3 ray) {
    vec4 place = texelFetch(iChannel1, flake_texel(id, 1), 0);
    vec4 normal = texelFetch(iChannel1, flake_texel(id, 3), 0);
    vec4 halo = texelFetch(iChannel1, flake_texel(id, 4), 0);
    vec3 p = place.xyz, colour = vec3(0.0);
    if (normal.w > 0.0) {
        vec4 turned = texelFetch(iChannel1, flake_texel(id, 2), 0);
        vec3 n = rotate(turned, vec3(0.0, 0.0, 1.0));
        float facing = dot(ray, n);
        if (abs(facing) > 1e-9) {
            vec3 hit = kEye + ray * (dot(p - kEye, n) / facing) - p;
            vec2 uv = vec2(dot(hit, rotate(turned, vec3(1.0, 0.0, 0.0))), dot(hit, rotate(turned, vec3(0.0, 1.0, 0.0)))) / place.w + 0.5;
            if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)))) {
                vec2 disc_ = texelFetch(iChannel1, flake_texel(id, 5), 0).xy;
                float r = length(uv * 2.0 - 1.0);
                float width = 0.05 + 0.63 * disc_.x;
                float t = clamp((r - 0.5 + width) / (2.0 * width), 0.0, 1.0);
                float disc = 1.0 - t * t * (3.0 - 2.0 * t);
                float profile = mix(disc, 1.0 - exp(-disc_.y * disc), disc_.x);
                vec3 point = hit + p, face = normalize(normal.xyz), lamp = normalize(kLamp - point);
                float highlight = pow(abs(dot(face, normalize(lamp + normalize(kEye - point)))), 35.0);
                vec3 light = abs(dot(face, lamp)) * 8.0 + highlight * 75.0 * film_tint(face);
                colour += profile * normal.w * (1.0 - exp(-0.039 * light));
            }
        }
    }
    if (halo.w > 0.0) {
        vec2 uv = ((kEye + ray * ((p.z - kEye.z) / ray.z)).xy - p.xy) / halo.w + 0.5;
        if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0))))
            colour += halo.rgb * exp(-4.4 * min(length(uv * 2.0 - 1.0), 1.0));
    }
    return colour;
}

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 pixel = vec2(fragCoord.x, iResolution.y - fragCoord.y), uv = pixel / iResolution.xy;
    Mood m = stored_mood(iChannel0);
    ivec2 size = max((ivec2(iResolution.xy) * 25 + 50) / 100, ivec2(1));
    vec3 radiance = sky(frame_uv(uv, iResolution.xy), m) + texelFetch(iChannel3, ivec2(fragCoord), 0).x;
    vec3 colour = clamp(tone(radiance, m), 0.0, 1.0) + glow(uv, size) * GLARE + (hash4(floor(fragCoord)).x - 0.5) / 255.0;
    ivec2 tile = ivec2(pixel) / tile_size(iResolution.xy);
    int bins = bin_row(iResolution.xy);
    vec3 ray = pixel_ray(pixel, iResolution.xy);
    for (int k = 0; k < kBinTexels; ++k) {
        vec4 ids = texelFetch(iChannel2, ivec2(tile.x * kBinTexels + k, bins + tile.y), 0);
        if (ids.x < 0.0)
            break;
        for (int j = 0; j < 4; ++j)
            if (ids[j] >= 0.0)
                colour += flake(int(ids[j]), ray);
    }
    fragColor = vec4(colour, 1.0);
}
`;
