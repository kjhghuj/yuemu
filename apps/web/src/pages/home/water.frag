precision highp float;
uniform vec3 resolution; // 画布宽高、标题区域高度
uniform float time;

// 波前向外传播，后续细波逐渐衰减。斜视水面时圆形波纹呈椭圆。
vec2 ripple(vec2 p, float age) {
    float radius = length(p);
    float behind = age * .39 - radius;
    float envelope = smoothstep(-.09, .07, behind) * exp(-3.5 * max(0., behind));
    float amplitude = envelope * smoothstep(0., .15, age) * (1. - smoothstep(1.7, 3.8, age));
    return p / max(radius, .04) * amplitude * .62 * cos(behind * 39. + 6. * behind * behind);
}

void main() {
    float h = resolution.z;
    vec2 uv = vec2(gl_FragCoord.x / resolution.x, (resolution.y - gl_FragCoord.y) / h);
    float aspect = resolution.x / h;
    vec2 p = (uv - .5) * vec2(aspect, 2.);
    float t = time * .62;
    vec2 drift = vec2(sin(2.6*p.y + 1.6*p.x + t), sin(2.2*p.x - 1.1*p.y - t));
    vec2 q = p + drift * vec2(.12, .24);
    q += .044 * sin(q.yx * 7. + q * 4. + t);
    vec2 slope = .34 * sin(q * vec2(3., 5.) + q.yx * 2. + t);
    slope += .16 * sin(q.yx * 7. + q * vec2(6., 10.) - t * 1.6);
    slope += .055 * sin(q * 18. - q.yx * 11. + t * 1.3);

    vec2 water = p + .046 * drift + .017 * slope;
    slope += .024 * sin(q * 36. + q.yx * 21. + t * 2.);
    slope += ripple(water - vec2(-.33 * aspect, .28), mod(time + 1.5, 4.4));
    slope += ripple(water - vec2(.32 * aspect, -.11), mod(time + .95, 5.2));
    slope += ripple(water - vec2(.12 * aspect, .94), mod(time + 3.3, 4.8));

    // 水面法线偏转两侧的冷光，在波峰上形成细窄的高光。
    vec2 light = p + slope * vec2(.46, .57);
    float side = smoothstep(-.8, .8, light.x);
    vec3 tint = mix(vec3(.018,.59,.94), vec3(.32,.32,1.), side);
    float band = light.y - .34 + abs(uv.x - .5) * .84 + .16 * sin(light.x * 3. + t);
    float shine = .48 * exp(-8. * band * band) + .32 * exp(-100. * band * band);
    float streak = band + slope.x * .23 - .09;
    vec3 color = vec3(.014,.035,.097) + tint * (.065 + shine);
    color += vec3(.68,.95,1.) * exp(-930. * streak * streak) * smoothstep(.05, .55, abs(slope.x - slope.y));
    color += tint * .32 * exp(-5. * abs(light.y - .92 + .14 * light.x));
    color += vec3(.14,.28,.44) * pow(max(0., .5 + slope.y * .48), 4.);
    float narrow = 1. - smoothstep(1.2, 2.6, aspect);
    float edge = smoothstep(.13 + .17 * narrow, .43 + .14 * narrow, abs(uv.x - .5));
    float shade = smoothstep(.17, .43, abs(uv.y - .58));
    color *= .25 + .75 * max(edge, shade);
    color *= .26 + .74 * smoothstep(.02, .38, uv.y);
    color = mix(color, vec3(6.,9.,20.)/255., smoothstep(.87, resolution.y / h, uv.y));
    gl_FragColor = vec4(color, 1.);
}
