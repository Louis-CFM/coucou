// The black hole of the Memory › Graph page (you), computed per pixel like Gargantua.
// Line-for-line port of BH_GLSL in design/prototype/memory-galaxy.html.
// - each pixel sends a light ray bent by gravity (Schwarzschild geodesic, horizon radius 1,
//   apparent shadow 2.6);
// - the accretion disk (3 to 11) is textured gas (fractal noise in a spiral, stretched along the
//   orbit) that turns: fast inside, slow outside; two layers take turns every 10 s so the spiral
//   never winds up forever;
// - a ray can cross the disk several times: that draws the arc above and below the shadow;
// - left side brighter (gas coming toward us, Doppler), hotter and whiter inside;
// - elev = disk inclination, follows the camera (thin band from the front, open from the side).
// Used as a GraphicsContext fill: `position` and `center` are in Canvas points, `radius` is the
// shadow radius in points, `quad` the half side of the filled square in shadow radii, `look` how the sky
// behind is turned (camera yaw, pitch + pan, and the slow spin of the galaxy).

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

// disk gas, one layer: angle turned by om * lt, a different seed per layer
float gas(float phi, float lr, float om, float lt, float seed) {
    float ph = phi - om * lt + 1.3 * lr;
    float3 q = float3(cos(ph) * 4.5, sin(ph) * 4.5, lr * 10.0 + seed);
    q += 0.9 * float3(noise(q * 1.9 + 3.1), noise(q * 1.9 + 7.7), noise(q * 1.9 + 1.3));   // turbulence
    return fbm(q);
}

float4 disk(float3 p, float3 v, float3 n, float3 e1, float3 e2, float time) {
    float r = length(p);
    float edge = smoothstep(2.7, 3.4, r) * (1.0 - smoothstep(5.5, 11.0, r));
    if (edge <= 0.0) return float4(0.0);
    float phi = atan2(dot(p, e2), dot(p, e1)), lr = log(r);
    float om = 0.9 * pow(3.0 / r, 1.5);
    float T = 10.0, t1 = modp(time, T), t2 = modp(time + T * 0.5, T);
    float w = abs(t1 / T * 2.0 - 1.0);
    float d = mix(gas(phi, lr, om, t1, 0.0), gas(phi, lr, om, t2, 37.0), w);
    d = smoothstep(0.34, 0.8, d);
    float3 vg = normalize(cross(n, p));
    float beta = 0.55 * sqrt(3.0 / r), cosa = dot(vg, -v);
    float D = sqrt(1.0 - beta * beta) / (1.0 - beta * cosa);
    float I = pow(3.0 / r, 2.0) * edge * pow(D, 3.0) * sqrt(max(0.0, 1.0 - 1.0 / r));
    float3 col = mix(float3(1.0, 0.86, 0.62), float3(0.8, 0.44, 0.17), smoothstep(3.2, 9.0, r));
    col = mix(col, float3(1.0, 0.95, 0.86), clamp((D - 1.0) * 0.9, 0.0, 0.8));
    float mu = max(abs(dot(v, n)), 0.1);
    float e = I * (0.12 + 1.7 * d) / sqrt(mu);
    return float4(col * e * 1.15, clamp(e * 1.3, 0.0, 1.0));
}

// sky behind the black hole: small stars on the celestial sphere (at most one per cell of a 3D grid,
// 75 cells per radian, about the density of the stars in the rest of the space), drawn at ~1 px whatever the zoom.
// Each star is a soft gaussian dot (sigma 0.7 to 0.9 px), not a hard disc: as the sky slides under the
// lens, a star moving across pixels keeps the same brightness instead of twinkling.
float sky(float3 d, float pixA) {
    float S = 75.0;
    float3 q = d * S, c = floor(q);
    if (hash(c + 3.7) > 0.5) return 0.0;
    float3 sp = c + 0.15 + 0.7 * float3(hash(c + 11.1), hash(c + 23.7), hash(c + 37.3));
    float dist = length(normalize(sp) - d) / pixA;   // angular distance to the star centre, in pixels
    float sigma = 0.7 + 0.2 * hash(c + 5.3);
    return (0.3 + 0.5 * hash(c + 9.1)) * exp(-0.5 * dist * dist / (sigma * sigma));
}

} // namespace galaxybh

[[ stitchable ]] half4 galaxyBlackHole(float2 position, float2 center, float radius, float time, float elev, float quad, float3 look) {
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
    // warm halo around the shadow, glow of the band seen from the front (stronger on the left),
    // thin photon ring straddling the shadow's edge (it also hides the stair steps of that edge)
    float halo = b > 2.6 ? 0.2 * exp(-(b - 2.6) * 0.8) : 0.0;
    float band = 0.3 * exp(-abs(s.y) * 1.4) * exp(-abs(s.x) * 0.16) * (1.0 - 0.4 * clamp(s.x * 0.35, -1.0, 1.0)) * max(0.0, 1.0 - sin(elev) * 2.5);
    float rk = (b - 2.61) * 10.0;
    float ring = 0.75 * exp(-rk * rk);
    float g = halo + band + ring;
    // the lens: inside a circle of 8.6 units (3.3 × the shadow) the background is replaced by the sky
    // seen through the black hole. The ray's FINAL direction (bent by gravity) is turned like the camera
    // (look): when you move, those stars slide, stretch and wind around the ring. No backdrop: the
    // background is already black.
    float Lr = 8.6, mask = 1.0 - smoothstep(Lr * 0.8, Lr, b), st = 0.0;
    if (!captured && mask > 0.0) {
        // softened deflection (75 %): the lens stays visible without packing the whole sky against the ring
        float3 v0 = normalize(float3(s, -60.0)), d = normalize(v0 + (normalize(v) - v0) * 0.75);
        float cz = cos(look.z), sz = sin(look.z);
        d = float3(d.x * cz - d.y * sz, d.x * sz + d.y * cz, d.z);
        float cy = cos(look.x), sy = sin(look.x);
        d = float3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
        float cp = cos(look.y), sp = sin(look.y);
        d = float3(d.x, d.y * cp - d.z * sp, d.y * sp + d.z * cp);
        // close to the ring the lens squeezes the sky into thin arcs where stars race across the pixels:
        // they fade out there (2.7 to 3.9 units) instead of flickering
        st = sky(d, 2.6 / radius / 60.0) * mask * smoothstep(2.7, 3.9, b);
    }
    float3 rgb = acc.rgb + (1.0 - acc.a) * (float3(1.0, 0.8, 0.55) * g + float3(1.0, 0.98, 0.95) * st);
    float back = min(1.0, g) * 0.6 + min(1.0, st);
    float a = captured ? 1.0 : acc.a + (1.0 - acc.a) * back;
    rgb = 1.0 - exp(-rgb * 1.5);
    if (captured) return half4(half3(rgb), 1.0h);
    float fade = 1.0 - smoothstep(quad * 2.6 * 0.78, quad * 2.6, b);
    return half4(half3(rgb * fade), half(a * fade));
}
