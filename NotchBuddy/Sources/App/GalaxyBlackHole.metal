// The black hole of the Memory › Graph page (you), computed per pixel like Gargantua.
// Line-for-line port of BH_GLSL in design/prototype/memory-galaxy.html.
// - each pixel sends a light ray bent by gravity (Schwarzschild geodesic, horizon radius 1,
//   apparent shadow 2.6);
// - the accretion disk (3 to 16) is textured gas (fractal noise in a spiral, fine filaments along
//   the orbit) that turns: fast inside, slow outside; two layers take turns every 10 s so the spiral
//   never winds up forever; white-hot inner edge, then gold, orange, deep red;
// - a ray can cross the disk several times: that draws the arc above and below the shadow;
// - left side much brighter and bluer (gas coming toward us, Doppler), right side darker and redder;
// - dust lanes in the disk (to 16), double photon ring with a wide glow, two-scale halo, warm haze
//   along the disk plane, band glow and a thin lens-flare streak; the shadow stays pure black;
//   filmic tone mapping;
// - elev = disk inclination, follows the camera (thin band from the front, open from the side).
// Used as a GraphicsContext fill: `position` and `center` are in Canvas points, `radius` is the
// shadow radius in points, `quad` the half side of the filled square in shadow radii, `look` how the sky
// behind is turned (camera yaw, pitch + pan, and the slow spin of the galaxy), `trail` the camera's
// motion of the last ~80 ms (the lensed stars leave streaks along it).

#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

namespace galaxybh {

float hash(float3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(float3 x) {
    float3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + float3(1, 0, 0)), f.x),
                   mix(hash(i + float3(0, 1, 0)), hash(i + float3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + float3(0, 0, 1)), hash(i + float3(1, 0, 1)), f.x),
                   mix(hash(i + float3(0, 1, 1)), hash(i + float3(1, 1, 1)), f.x), f.y), f.z);
}

float fbm(float3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 1.7; a *= 0.5; }
    return v;
}

float modp(float x, float y) { return x - y * floor(x / y); }

// disk gas, one layer: angle turned by om * lt, a different seed per layer; fine streaks along the
// orbit on top (the gas pulled into filaments)
float gas(float phi, float lr, float om, float lt, float seed) {
    float ph = phi - om * lt + 1.3 * lr;
    float3 q = float3(cos(ph) * 4.5, sin(ph) * 4.5, lr * 10.0 + seed);
    q += 0.9 * float3(noise(q * 1.9 + 3.1), noise(q * 1.9 + 7.7), noise(q * 1.9 + 1.3));   // turbulence
    float fil = noise(float3(cos(ph) * 1.6, sin(ph) * 1.6, lr * 46.0 + seed));
    return fbm(q) * (0.7 + 0.6 * fil);
}

float4 disk(float3 p, float3 v, float3 n, float3 e1, float3 e2, float time) {
    float r = length(p);
    float edge = smoothstep(2.6, 3.2, r) * (1.0 - smoothstep(7.0, 16.0, r));
    if (edge <= 0.0) return float4(0.0);
    float phi = atan2(dot(p, e2), dot(p, e1)), lr = log(r);
    float om = 1.1 * pow(3.0 / r, 1.5);
    float T = 10.0, t1 = modp(time, T), t2 = modp(time + T * 0.5, T);
    float w = abs(t1 / T * 2.0 - 1.0);
    float d = mix(gas(phi, lr, om, t1, 0.0), gas(phi, lr, om, t2, 37.0), w);
    d = smoothstep(0.26, 0.86, d);
    // dust lanes: slightly darker rings that give the disk depth
    float lanes = 0.62 + 0.38 * smoothstep(-0.4, 0.9, sin(lr * 24.0 + 2.2 * noise(float3(phi * 0.8, lr * 6.0, 4.0))));
    d *= lanes;
    // Doppler: the gas coming toward us (left) is much brighter and cooler (blue-white), the gas
    // going away darker and redder
    float3 vg = normalize(cross(n, p));
    float beta = 0.6 * sqrt(3.0 / r), cosa = dot(vg, -v);
    float D = sqrt(1.0 - beta * beta) / (1.0 - beta * cosa);
    float I = pow(3.0 / r, 1.8) * edge * pow(D, 3.6) * sqrt(max(0.0, 1.0 - 1.0 / r));
    // temperature: white-hot at the inner edge, gold, orange, deep red outside
    float k = smoothstep(3.0, 10.0, r);
    float3 col = mix(float3(1.0, 0.97, 0.92), float3(1.0, 0.76, 0.40), smoothstep(0.0, 0.35, k));
    col = mix(col, float3(0.95, 0.42, 0.13), smoothstep(0.3, 0.7, k));
    col = mix(col, float3(0.55, 0.13, 0.05), smoothstep(0.65, 1.0, k));
    col = mix(col, float3(0.86, 0.92, 1.0), clamp((D - 1.0) * 1.1, 0.0, 0.55));
    col = mix(col, float3(0.75, 0.2, 0.07), clamp((1.0 - D) * 1.4, 0.0, 0.5));
    float mu = max(abs(dot(v, n)), 0.1);
    float rr = (r - 3.05) * 3.2, rim = exp(-rr * rr);             // glowing inner edge (no pow of a negative)
    float e = I * (0.1 + 2.2 * d + 1.6 * rim) / sqrt(mu);
    return float4(col * e * 1.3, clamp(e * 1.3, 0.0, 1.0));
}

// sky behind the black hole: few stars on the celestial sphere (one cell in five of a 3D grid,
// 75 cells per radian), drawn at ~1 px whatever the zoom.
// Each star is a soft gaussian dot (sigma 0.7 to 0.9 px), not a hard disc: as the sky slides under the
// lens, a star moving across pixels keeps the same brightness instead of twinkling.
float sky(float3 d, float pixA) {
    float S = 75.0;
    float3 q = d * S, c = floor(q);
    if (hash(c + 3.7) > 0.2) return 0.0;
    float3 sp = c + 0.15 + 0.7 * float3(hash(c + 11.1), hash(c + 23.7), hash(c + 37.3));
    float dist = length(normalize(sp) - d) / pixA;   // angular distance to the star centre, in pixels
    float sigma = 0.7 + 0.2 * hash(c + 5.3);
    return (0.35 + 0.55 * hash(c + 9.1)) * exp(-0.5 * dist * dist / (sigma * sigma));
}

// the direction d turned like the camera (L: yaw, pitch, the galaxy's spin)
float3 turn(float3 d, float3 L) {
    float cz = cos(L.z), sz = sin(L.z);
    d = float3(d.x * cz - d.y * sz, d.x * sz + d.y * cz, d.z);
    float cy = cos(L.x), sy = sin(L.x);
    d = float3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
    float cp = cos(L.y), sp = sin(L.y);
    return float3(d.x, d.y * cp - d.z * sp, d.y * sp + d.z * cp);
}

float3 aces(float3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

} // namespace galaxybh

[[ stitchable ]] half4 galaxyBlackHole(float2 position, float2 center, float radius, float time, float elev, float quad, float3 look, float3 trail) {
    using namespace galaxybh;
    float2 s = (position - center) / radius * 2.6;
    s.y = -s.y;                                   // screen y goes down, the shader's y goes up
    float b = length(s);
    float ce = cos(elev), se = sin(elev);
    float3 n = float3(0.0, ce, se), e1 = float3(1.0, 0.0, 0.0), e2 = float3(0.0, se, -ce);
    // perspective camera 60 units away: each pixel looks in a slightly different direction
    float3 p = float3(0.0, 0.0, 60.0), v = normalize(float3(s, -60.0));
    float3 h = cross(p, v);
    float h2 = dot(h, h);
    float4 acc = float4(0.0);
    bool captured = false;
    float side0 = dot(p, n);
    for (int i = 0; i < 220; i++) {
        float r = length(p);
        float dt = clamp(0.07 * r, 0.02, 1.5);
        v += -1.5 * h2 * p / pow(r, 5.0) * dt;
        float3 pn = p + v * dt;
        float side1 = dot(pn, n);
        if (side0 * side1 < 0.0) {
            float3 hp = mix(p, pn, side0 / (side0 - side1));
            float4 c = disk(hp, normalize(v), n, e1, e2, time);
            acc.rgb += (1.0 - acc.a) * c.rgb;
            acc.a += (1.0 - acc.a) * c.a;
        }
        side0 = side1;
        p = pn;
        if (dot(p, p) < 1.0) { captured = true; break; }
        if (r > 32.0 && dot(p, v) > 0.0) break;
        if (acc.a > 0.995) break;
    }
    // lights around: wide warm halo, glow of the band seen from the front (stronger on the side coming
    // toward us), a double photon ring (a thin bright one, a thinner one just outside), and a very thin
    // horizontal streak of light along the disk, like a cinema lens flare
    float lean = 1.0 - 0.45 * clamp(s.x * 0.3, -1.0, 1.0);
    float open = max(0.0, 1.0 - sin(elev) * 2.2);
    float halo = b > 2.6 ? 0.3 * exp(-(b - 2.6) * 0.55) + 0.1 * exp(-(b - 2.6) * 0.2) : 0.0;
    // warm haze around the disk plane: the black hole bathes in its own light
    float haze = 0.1 * exp(-abs(s.y) * 0.45) * exp(-b * 0.11) * (0.5 + 0.5 * open);
    float band = 0.42 * exp(-abs(s.y) * 1.15) * exp(-abs(s.x) * 0.13) * lean * open;
    float flare = 0.3 * exp(-abs(s.y) * 16.0) * exp(-abs(s.x) * 0.07) * lean * (0.4 + 0.6 * open);
    float rk = (b - 2.61) * 12.0, rk2 = (b - 2.72) * 30.0;
    float rk3 = (b - 2.63) * 3.5;
    float ring = 1.15 * exp(-rk * rk) + 0.4 * exp(-rk2 * rk2) + 0.3 * exp(-rk3 * rk3);   // + the ring's wide glow
    // the shadow stays pure black (only the disk passes in front): the contrast is what makes it
    float g = captured ? 0.0 : halo + band + ring + flare + haze;
    // the lens: inside a circle of 8.6 units (3.3 × the shadow), the sky seen through the black hole.
    // The ray's FINAL direction is turned like the camera: when you move, those stars slide and wind
    // around the ring. `trail` = the camera's motion of the last ~80 ms: each star leaves a streak
    // along the path the lens makes it follow (a sense of speed). Close to the ring, where the lens
    // squeezes the sky into thin arcs, they fade out instead of flickering.
    float Lr = 8.6, mask = 1.0 - smoothstep(Lr * 0.8, Lr, b), st = 0.0;
    if (!captured && mask > 0.0) {
        // softened deflection (75 %): the lens stays visible without packing the whole sky against the ring
        float3 v0 = normalize(float3(s, -60.0)), d0 = normalize(v0 + (normalize(v) - v0) * 0.75);
        float pixA = 2.6 / radius / 60.0;
        // at most ~30 px of sky behind each star (more would break into dots), one sample per ~1.3 px
        float tl = length(trail);
        float3 tr = trail * min(1.0, 30.0 * pixA / max(tl, 1e-6));
        float nS = clamp(length(tr) / pixA * 0.8, 1.0, 24.0);
        for (int k = 0; k < 24; k++) {
            if (float(k) >= nS) break;
            float t = nS <= 1.0 ? 0.0 : float(k) / (nS - 1.0);
            st = max(st, sky(turn(d0, look - tr * t), pixA) * (1.0 - 0.8 * t));
        }
        st *= mask * smoothstep(2.7, 3.9, b);
    }
    float3 rgb = acc.rgb + (1.0 - acc.a) * (float3(1.0, 0.76, 0.48) * g + float3(1.0, 0.98, 0.95) * st);
    float back = min(1.0, g) * 0.6 + min(1.0, st);
    float a = captured ? 1.0 : acc.a + (1.0 - acc.a) * back;
    rgb = aces(rgb * 1.5);   // filmic: bright cores stay white, colours stay rich
    if (captured) return half4(half3(rgb), 1.0h);
    float fade = 1.0 - smoothstep(quad * 2.6 * 0.78, quad * 2.6, b);
    return half4(half3(rgb * fade), half(a * fade));
}
