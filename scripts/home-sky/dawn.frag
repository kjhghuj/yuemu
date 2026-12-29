#version 330
uniform vec2 resolution;
uniform sampler2D field;
uniform float phase;
out vec4 color;

// 按画面高度计量距离。读取帧缓冲的第一行直接用作视频顶边。
float n(vec2 p) { return textureLod(field, p / 512., 0.).r; }
float sq(float x) { return x*x; }
float halo(vec2 p) { return 1. / (1. + dot(p,p)); }
vec2 orbit(float a) { return vec2(cos(a), sin(a)); }
const mat2 spin = mat2(1.64,1.21,-1.21,1.64);

float mist(vec2 p) {
    float f = 0., a = .5;
    for (int i = 0; i < 8; ++i) {
        f += a * (n(p) - .5);
        p = spin * p;
        a *= .54;
    }
    return f;
}

float glint(vec2 p) {
    return 1.2 * halo(p) + .32 * (halo(p * vec2(.14,3)) + halo(p * vec2(3,.17)))
        + .11 * halo(p * .16);
}

float stars(vec2 p, float scale, float size) {
    vec2 cell = floor(p * scale);
    float seed = n(cell + .5);
    vec2 center = vec2(n(cell + 37.5), n(cell - 72.5));
    vec2 d = (fract(p * scale) - .1 - .8 * center) / (scale * size);
    float flash = .74 + .26 * sin(phase * (2. + floor(4. * center.x)) + 67. * seed);
    return pow(seed, 9.) * flash * (size > .001 ? glint(d)*exp(-dot(d,d)*.016) : exp(-dot(d,d)));
}

// 流星沿斜线匀速滑过，尾迹和星芒在下一次出现前一起消隐。
vec3 meteor(vec2 p, vec2 start, float delay) {
    float t = fract(phase / 6.2831853 + delay) * 5.;
    if (t >= 1.) return vec3(0);
    vec2 d = mat2(.88,.475,-.475,.88) * (p - start) + vec2(t * .74,0);
    float tail = exp(-abs(d.y) * 1300. - abs(d.x)*15.) * smoothstep(0.,.005,d.x);
    return sq(sin(3.141593 * t)) * (vec3(.62,.93,1.4)*tail + vec3(1.1,1.55,2)*glint(d*670.));
}

// 沿视线累积不同深度的光幕，褶皱的顶端逐渐散入星云。
vec3 aurora(vec2 p) {
    vec3 light = vec3(0);
    for (int i = 0; i < 48; ++i) {
        float z = float(i) / 48.;
        float x = p.x * (2. + z) + .16 * sin(phase + 4. * z);
        float ripple = .048 * sin(5.*x + 2.*phase) + .12 * sin(2.*x + phase);
        float edge = .56 + .22 * x + .16 * z + ripple + .09 * n(vec2(x*4.,z*3.) + .65*orbit(phase));
        float h = edge - p.y;
        float beam = n(vec2(93.*x, 6.*z)) + .35*n(vec2(x*364.,z));
        vec3 tint = mix(vec3(.12,1.,.96), vec3(.41,.24,1.), smoothstep(.0,.15,h));
        light += tint * beam * smoothstep(-.024,.016,h) * exp(-max(h,0.)*12.);
    }
    return .032 * light * smoothstep(-.12,.9,-p.x);
}

vec3 firmament(vec2 p, float width) {
    vec2 drift = orbit(phase);
    float v = p.y;
    vec3 sky = mix(vec3(.013,.021,.078), vec3(.084,.09,.267), smoothstep(.01,.53,v));
    sky += vec3(.42,.13,.24)*smoothstep(.32,.7,v);
    sky += vec3(.63,.32,.13)*smoothstep(.49,.67,v);
    sky += vec3(.015,.16,.42)*halo((p-vec2(-.85,.34))*3.);
    sky += vec3(.29,.069,.36)*halo((p-vec2(.85,.44))*3.);

    float u = p.x / width;
    vec2 cloud = vec2(p.x, v-.57+1.6*u*u-.14*u);
    vec2 q = cloud * vec2(4.,6.) + drift * .105;
    q += vec2(mist(q + 4.), mist(q - 5.)) * 1.9;
    float dust = mist(q*2. + .16*drift);
    float gas = sq(max(.0,.42 + dust + mist(q*7.)*.58)) / (1.+sq(9.*cloud.y + 1.1*q.y));
    vec3 tint = mix(vec3(.26,.44,1.), vec3(.81,.28,.76), smoothstep(-.44,-.09,u));
    sky += tint*gas*1.5 + vec3(.64,.56,.66)*sq(gas);
    sky += aurora(p);
    float points = stars(p,168.,.00085) * (.42 + 1.7*gas) + stars(p,51.,.00096)*.76 + stars(p,13.,.0015);
    sky += points * vec3(.82,.91,1.14) * (1.-smoothstep(.38,.62,v));
    sky += meteor(p,vec2(-.12,-.02),.11) + meteor(p,vec2(.68,-.04),.45)
        + meteor(p,vec2(-.35,.13),.77);
    return sky;
}

vec3 planet(vec3 sky, vec2 p) {
    // 行星坐标系中，星环的近半圈在球体前。光源来自左下方的地平线。
    vec2 q = mat2(.941,.338,-.338,.941) * p;
    vec3 sun = normalize(vec3(-1.,.29,-.48));
    float r = length(q);
    float incidence = dot(q/max(.01,r),sun.xy);
    vec3 glow = mix(vec3(.18,.32,1.),vec3(1.,.54,.38), smoothstep(-.45,.9,incidence));
    float rim = exp(-abs(r-1.)*7.);
    sky += glow * (.38*rim + .13)*exp(-abs(r-1.)*1.65) * (1.-smoothstep(2.3,2.7,r));
    if (r < 1.01) {
        vec3 normal = vec3(q,sqrt(max(0.,1.-r*r)));
        float light = dot(normal,sun);
        vec2 tex = vec2(atan(normal.x,normal.z) + .25*sin(phase), normal.y);
        float lat = tex.y + mist(tex * vec2(3.,7.) + .08*orbit(phase))*.14;
        float bands = mist(vec2(tex.x*2.,lat*26.)) + .42*mist(tex*vec2(7.,98.));
        vec3 clouds = mix(vec3(.33,.22,.61),vec3(1.,.74,.65),.58+.96*bands-.24*sin(lat*16.));
        vec3 body = vec3(.03,.043,.143) + vec3(.027,.017,.05)*bands;
        body += (.045 + .9 * pow(max(.0,light+.1),.74))*clouds;
        body += glow * (.16 * rim + pow(1.-normal.z,2.) * (.57+.51*incidence));
        sky = mix(body,sky,smoothstep(.994,1.006,r));
    }

    vec3 ring = vec3(q.x, q.y, q.y * 5.7);
    float radius = length(ring);
    if ((q.y>0. || r>1.) && radius>1.15 && radius<2.65) {
        float grains = n(vec2(radius*49.,.5))*.37 + n(vec2(radius*142.,.5))*.22;
        float ice = smoothstep(1.19,1.51,radius) * (1.-smoothstep(1.86,1.89,radius));
        ice += smoothstep(1.917,1.95,radius) * (1.-smoothstep(2.16,2.28,radius)) * .72;
        ice += .47*exp(-abs(radius-2.34)*121.) + .29*exp(-abs(radius-2.49)*96.);
        float shadow = smoothstep(.91,1.06,length(ring - sun * min(dot(ring,sun),0.)));
        vec3 tint = mix(vec3(1.,.69,.51), vec3(.61,.72,1.), .5+.2*q.x);
        sky = mix(sky, tint*(.12+1.29*shadow), ice*(.38+grains));
    }
    float a = phase + .68;
    vec2 moon = vec2(cos(a),.173*sin(a))*2.33;
    float visible = sin(a)>0. ? 1. : smoothstep(.98,1.04,length(moon));
    sky += vec3(.98,.83,.66)*glint((q-moon)*73.)*visible;
    vec2 flare = p - vec2(-.801,.598);
    sky += vec3(.88,.54,.26)*(.74+.26*sin(phase*2.))*
        (.38*halo(flare * vec2(6.,152.)) + .66*halo(flare*14.));
    return sky;
}

// 山谷由多层带脊噪声构成。沿视线找到山体交点，再用相邻高度求积雪和受光面。
float elevation(vec2 p) {
    float ridge = .42*smoothstep(.27,1.96,abs(p.x + .225*p.y)) + .36*smoothstep(2.4,4.1,p.y);
    ridge *= .83 + .42*smoothstep(.8,2.4,abs(p.x)) * n(.98*p);
    ridge += .29*smoothstep(.9,1.74,-p.x) + .08*smoothstep(1.6,2.1,p.x);
    float base = ridge * smoothstep(.32,1.78,p.y);
    p += .19*vec2(n(p*2.), n(9.+p*2.));
    p = p*.85 + vec2(61,5);
    float peak = .12, gain = .59;
    for (int i = 0; i < 9; ++i) {
        float fold = 1.-abs(2.*n(p)-1.);
        peak += gain*fold*fold;
        gain *= .50 * min(1.,fold*2.4);
        p = spin*p;
    }
    return base * peak;
}

vec3 valley(vec3 sky, vec2 p, float sunX) {
    vec3 eye = vec3(0,.24,0), ray = vec3(p.x,.648-p.y,1.);
    float d = .42, stepSize = .0;
    for (int i = 0; i < 180; ++i) {
        vec3 point = eye + ray*d;
        if (point.y < elevation(point.xz)) break;
        stepSize = d*.018;
        d += stepSize;
        if (d>8.) return sky;
    }
    for (int i = 0; i < 9; ++i) {
        stepSize *= .5;
        vec3 point = eye + ray*(d-stepSize);
        if (point.y < elevation(point.xz)) d -= stepSize;
    }
    vec3 hit = eye + ray*d;
    float eps = .002*d;
    vec3 normal = normalize(vec3(hit.y-elevation(hit.xz+vec2(eps,0)),eps,hit.y-elevation(hit.xz+vec2(0,eps))));
    vec3 light = normalize(vec3(sunX,.16,1.));
    float diffuse = max(.0,dot(normal,light));
    float snow = smoothstep(.33,.66,hit.y + normal.y*.18 + .11*mist(hit.xz*20.));
    vec3 rock = vec3(.021,.025,.095) + vec3(.048,.063,.18) * max(.0,normal.y);
    rock += snow*vec3(.035,.045,.116);
    rock += vec3(1.,.46,.31)*diffuse*(.09+.42*snow);
    // 山腰的云海随山体深度渐隐，让近景仍然保留剪影。
    vec2 drift = orbit(phase);
    vec2 uv = p * vec2(5.,26.) + drift*.27;
    float clouds = mist(uv + 1.4*mist(uv*.63 + drift*.19)) + .19*mist(uv*5.);
    float haze = 1. - exp(-.077*d*d);
    float glow = halo(vec2((p.x-sunX)*2.6,(p.y-.59)*10.));
    vec3 air = vec3(.185,.16,.413) + vec3(.79,.37,.21)*glow;
    air += (vec3(.61,.28,.41)+vec3(.7,.4,.23)*glow)*max(0.,clouds+.24)*exp(-sq((p.y-.637)*10.));
    return mix(rock,air,haze);
}

void main() {
    float width = resolution.x / resolution.y;
    bool compact = width < 2.;
    vec2 p = (gl_FragCoord.xy - vec2(.5 * resolution.x,0)) / resolution.y;
    vec2 center = compact ? vec2(.358,.235) : vec2(.742,.315);
    center += vec2(.019,.011)*orbit(phase);
    vec3 c = firmament(p,width);
    if (abs(p.x-center.x)<.5) {
        vec3 base = c;
        c = vec3(0);
        for (int i = 0; i < 4; i++) {
            vec2 offset = (vec2(i%2,i/2) - .5)*.5 / resolution.y;
            c += .25*planet(base, (p-center+offset)/(compact ? .11 : .181));
        }
    }
    vec2 sun = vec2(compact ? -.214 : -.306,.583 + .008*sin(phase));
    vec2 delta = p - sun;
    c += vec3(1.,.42,.17) * halo(delta * vec2(3.6,13.));
    c += vec3(1.,.95,.52) * halo(delta * 26.);
    if (p.y>.16) c = valley(c,p,sun.x);
    c += vec3(1.,.64,.21)*(.92*halo(delta*vec2(8.,28.))+.44*halo(delta*vec2(4.,257.)))*(.86+.14*cos(phase));
    c *= 1. - .6 * exp(-sq(sq(p.x*(compact ? 2.56 : 2.15)))-sq((p.y-.367)*5.55));
    c = min(c,vec3(.72)) + .28*(1.-exp(-max(c-.72,vec3(0))/.28));
    color = vec4(c,1.);
}
