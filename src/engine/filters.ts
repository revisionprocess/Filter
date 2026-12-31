import type { FilterId, FilterState, Params, ParamValue } from '../state/types';

/** Strengths for the effects shader; 0 disables an effect. */
export interface EffectSpec {
  distortion: number;
  aberration: number;
  softness: number;
  bloom: number;
  bloomThreshold: number;
  glow: number;
  fade: number;
  vignette: number;
  grain: number;
  grainSize: number;
  grainColor: number;
  leaks: number;
  halation: number;
  specks: number;
  jpeg: number;
  /** Text burned into the lower right corner. */
  stamp: string | null;
}

export const NO_EFFECTS: Readonly<EffectSpec> = {
  distortion: 0, aberration: 0, softness: 0, bloom: 0, bloomThreshold: 0.7, glow: 0, fade: 0, vignette: 0,
  grain: 0, grainSize: 1, grainColor: 0, leaks: 0, halation: 0, specks: 0, jpeg: 0, stamp: null,
};

export type Control =
  | { key: string; label: string; type: 'range'; min: number; max: number; value: number; unit?: string }
  | { key: string; label: string; type: 'toggle'; value: boolean }
  | { key: string; label: string; type: 'choice'; options: readonly [value: string, label: string][]; value: string }
  | { key: string; label: string; type: 'date'; value: string; needs: string }
  | { key: string; label: string; type: 'palette'; value: readonly (string | null)[] };

export interface FilterDef {
  id: FilterId;
  name: string;
  about: string;
  controls: readonly Control[];
  /** GLSL body defining `vec3 grade(vec3 c, vec3 soft)`. */
  grade?: string;
  /** Up to four numbers for the grade shader, in `uP`. */
  uniforms?: (p: Reader) => number[];
  effects?: (p: Reader) => Partial<EffectSpec>;
  /** Filters that need their own passes. */
  special?: 'velocity' | 'portrait' | 'poster';
  /** Adds a "new pattern" button for seeded randomness. */
  seeded?: boolean;
}

/** Reads a filter's parameters, falling back to its defaults. */
export class Reader {
  constructor(private readonly def: Pick<FilterDef, 'controls'>, private readonly params: Params) {}
  get<T extends ParamValue>(key: string): T {
    return (this.params[key] ?? this.def.controls.find((c) => c.key === key)?.value) as T;
  }
  /** A range value scaled to 0..1 (or -1..1). */
  unit(key: string): number { return this.get<number>(key) / 100; }
  on(key: string): boolean { return this.get<boolean>(key); }
}

const range = (key: string, label: string, value: number, min = 0, max = 100, unit?: string): Control =>
  ({ key, label, type: 'range', min, max, value, ...(unit ? { unit } : {}) });
const toggle = (key: string, label: string, value: boolean): Control => ({ key, label, type: 'toggle', value });
const STAMP: Control[] = [toggle('stamp', 'Date stamp', false), { key: 'date', label: 'Date', type: 'date', value: '', needs: 'stamp' }];
const stampText = (p: Reader) => (p.on('stamp') ? formatStamp(p.get<string>('date')) : null);

/** `2024-07-04` becomes `'24 7 4`, as compact cameras print it. */
export function formatStamp(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `'${m[1]!.slice(2)} ${Number(m[2])} ${Number(m[3])}` : '';
}

export const FILTERS: readonly FilterDef[] = [
  { id: 'none', name: 'Original', about: 'No filter', controls: [] },
  {
    id: 'lux', name: 'LUX', about: 'Balanced enhancement, tuned to the histogram of this photo',
    controls: [range('clarity', 'Clarity', 40), range('vignette', 'Vignette', 20)],
    uniforms: (p) => [p.unit('clarity')],
    effects: (p) => ({ vignette: p.unit('vignette') * 0.7 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      float y=luma(c),ys=luma(soft),chroma0=length(oklab(clamp(c,0.,1.)).yz);
      /* exposure -10%, in linear light */
      vec3 l=toLinear(c)*.9;c=toSrgb(l);
      /* black and white points measured from the photo */
      float b=min(uStats.x*.9+.008,.14),w=max(mix(1.,uStats.y*1.01,.85),.7);
      vec3 s=(c-b)/(w-b);
      vec3 over=max(s-.9,0.);c=min(s,.9)+.1*(1.-exp(-over/.1));
      vec3 toe=max(.03-c,0.);c=max(c,.03)-.03*(1.-exp(-toe/.03));
      /* open shadows and hold highlights by region, keeping local contrast */
      float g=clamp(mix(luma(c),ys,.55),0.,1.);
      float lift=.15*pow(1.-g,3.)*smoothstep(0.,.09,luma(c))*(1.35-uStats.z);
      float hold=.10*smoothstep(.62,1.,g);
      float Y=max(luma(c),1e-3);
      c*=(Y+lift-hold*Y)/Y;
      c+=clamp(y-ys,-.3,.3)*uP[0]*.55*(1.-pow(abs(2.*y-1.),2.));
      c=contrast(c,.26);
      /* tone curves also push colour; allow only a slight, even gain */
      vec3 h=oklab(clamp(c,0.,1.));
      float ch=length(h.yz),want=chroma0*(1.+.12*(1.-.75*skin(c)));
      h.yz*=ch>1e-4?mix(min(ch,want),want,.8)/ch:1.;
      return unoklab(h);
    }`,
  },
  {
    id: '35mm', name: '35MM', about: 'An imperfect roll of film from an old point-and-shoot',
    seeded: true,
    controls: [range('grain', 'Grain', 45), range('leaks', 'Light leaks', 55), range('lens', 'Lens flaws', 50), range('dust', 'Dust', 30), ...STAMP],
    effects: (p) => ({
      softness: 0.32, distortion: p.unit('lens') * 0.36, aberration: p.unit('lens') * 0.75, grain: p.unit('grain') * 0.95, grainSize: 1.15,
      grainColor: 0.35, leaks: p.unit('leaks') * 1.15, halation: 0.35, bloomThreshold: 0.72, specks: p.unit('dust'), vignette: 0.32, stamp: stampText(p),
    }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      c=contrast(c,.18);
      /* dye layers that no longer line up */
      c.r=mix(c.r,c.r*c.r*(3.-2.*c.r),.45)*.97+.045;
      c.g=pow(max(c.g,0.),.96)*.93+.045;
      c.b=c.b*.74+.125;
      c=chroma(c,.84);
      return split(c,vec3(-.012,.012,.014),vec3(.035,.02,-.03));
    }`,
  },
  {
    id: 'mono', name: 'MONO', about: 'Classic black and white from true luminance',
    controls: [range('contrast', 'Contrast', 25, -100, 100), range('grain', 'Film grain', 0)],
    uniforms: (p) => [p.unit('contrast')],
    effects: (p) => ({ grain: p.unit('grain'), grainSize: 1 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      float y=toSrgb(vec3(dot(toLinear(c),LUM))).r;
      y=max(0.,(y-.02)/.98);
      y=contrast(vec3(y),uP[0]).r;
      float over=max(y-.88,0.);
      return vec3(min(y,.88)+.12*(1.-exp(-over/.12)));
    }`,
  },
  {
    id: 'noir', name: 'NOIR', about: 'Hard light, deep shadow, black-and-white cinema',
    controls: [range('drama', 'Drama', 60), range('grain', 'Grain', 35), range('vignette', 'Vignette', 45)],
    uniforms: (p) => [p.unit('drama')],
    effects: (p) => ({ grain: p.unit('grain') * 0.9, grainSize: 0.8, vignette: p.unit('vignette') * 0.95, bloom: 0.12, bloomThreshold: 0.8 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      /* a red filter over the lens: dark skies, luminous skin */
      const vec3 red=vec3(.62,.34,.04);
      float y=dot(c,red),ys=dot(soft,red);
      y+=(y-ys)*.55;
      float pivot=mix(.42,.5,uP[0])*mix(1.,.5+ys,.35);
      float k=mix(4.,9.5,uP[0]);
      float lo=1./(1.+exp(k*pivot)),hi=1./(1.+exp(-k*(1.-pivot)));
      return vec3(clamp((1./(1.+exp(-k*(y-pivot)))-lo)/(hi-lo),0.,1.));
    }`,
  },
  {
    id: 'velocity', name: 'VELOCITY', about: 'Speed, drawn with motion blur and streaking light', special: 'velocity',
    controls: [
      { key: 'mode', label: 'Motion', type: 'choice', options: [['linear', 'Directional'], ['zoom', 'Zoom']], value: 'linear' },
      range('motion', 'Motion', 45), range('angle', 'Angle', 0, -90, 90, '°'), range('streaks', 'Light streaks', 50),
      range('split', 'Colour split', 40), toggle('keep', 'Keep subject sharp', false),
    ],
    effects: (p) => ({ bloom: p.unit('streaks') * 0.45, bloomThreshold: 0.72 }),
    grade: `vec3 grade(vec3 c,vec3 soft){return chroma(contrast(c,.22),1.08);}`,
  },
  {
    id: 'y2k', name: 'Y2K', about: 'Direct flash on a two-megapixel compact',
    seeded: true,
    controls: [range('flash', 'Flash', 55), range('noise', 'Digital noise', 45), range('jpeg', 'Compression', 45), ...STAMP],
    uniforms: (p) => [p.unit('flash')],
    effects: (p) => ({
      softness: 0.22, grain: p.unit('noise') * 0.85, grainSize: 0.95, grainColor: 0.9, jpeg: p.unit('jpeg') * 1.4,
      bloom: 0.22, bloomThreshold: 0.82, aberration: 0.2, stamp: stampText(p),
    }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      /* flash falls off with distance from the lens axis, and lights what is near white */
      vec2 q=(uv-vec2(.5,.47))*uUnit*2.;
      float f=exp(-dot(q,q)*1.5);
      vec3 l=toLinear(c);
      l*=mix(1.12,mix(.62,2.15,f),uP[0]);
      c=toSrgb(l);
      /* a small sensor clips abruptly */
      c=min(c*1.04,1.);
      float y=luma(c),s=skin(c);
      c+=vec3(-.045,.028,.03)*pow(1.-clamp(y,0.,1.),2.);
      c+=vec3(.055,.012,-.03)*s;
      c=c*.95+.035;
      return chroma(c,1.08);
    }`,
  },
  {
    id: 'portrait', name: 'PORTRAIT', about: 'A fast lens: the subject stays sharp, the rest falls away', special: 'portrait',
    controls: [range('blur', 'Background blur', 45), range('feather', 'Edge softness', 15), range('enhance', 'Subject light', 40)],
  },
  {
    id: 'poster', name: 'POSTER', about: 'Screen-print artwork from one to eight flat inks', special: 'poster',
    controls: [
      range('colors', 'Colours', 5, 1, 8), { key: 'palette', label: 'Inks', type: 'palette', value: [] },
      range('threshold', 'Threshold', 0, -100, 100), range('spread', 'Tonal spread', 0, -100, 100),
      range('detail', 'Detail', 55), range('simplify', 'Simplify edges', 45),
      range('dither', 'Dither', 0), toggle('transparent', 'Transparent background', false),
    ],
  },
  {
    id: 'cool', name: 'COOL', about: 'North light, clean and blue',
    controls: [range('chill', 'Chill', 50)],
    uniforms: (p) => [p.unit('chill')],
    grade: `vec3 grade(vec3 c,vec3 soft){
      vec3 wb=mix(vec3(1.),vec3(.76,.99,1.24),uP[0]*1.3);
      vec3 l=toLinear(c)*wb;l/=dot(wb,LUM);c=toSrgb(l);
      float y=clamp(luma(c),0.,1.);
      c=chroma(c,.84);
      c+=vec3(-.03,.008,.045)*4.*y*(1.-y)*uP[0];
      /* highlights stay clean paper white */
      c=mix(c,vec3(luma(c))*vec3(.99,1.,1.012),smoothstep(.74,1.,y)*.75);
      return contrast(c,.1);
    }`,
  },
  {
    id: 'warm', name: 'WARM', about: 'Late afternoon through an amber glass',
    controls: [range('gold', 'Gold', 50)],
    uniforms: (p) => [p.unit('gold')],
    grade: `vec3 grade(vec3 c,vec3 soft){
      float s=skin(c);
      vec3 wb=mix(vec3(1.),vec3(1.2,1.,.66),uP[0]*1.25*(1.-.55*s));
      vec3 l=toLinear(c)*wb;l/=dot(wb,LUM);c=toSrgb(l);
      float y=clamp(luma(c),0.,1.);
      c+=vec3(.035,.014,-.02)*y*uP[0];
      /* highlights bend over instead of clipping */
      vec3 over=max(c-.7,0.);c=min(c,.7)+.27*(1.-exp(-over/.27));
      return c+vec3(.012,.004,0.)*(1.-y);
    }`,
  },
  {
    id: 'retro', name: 'RETRO', about: 'A 1970s print that spent decades in an album',
    controls: [range('age', 'Age', 50), range('grain', 'Grain', 30)],
    uniforms: (p) => [p.unit('age')],
    effects: (p) => ({ grain: p.unit('grain') * 0.85, grainSize: 1.35, vignette: 0.14, softness: 0.1 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      vec3 h=oklab(clamp(c,0.,1.));
      /* greens drift to olive, blues to teal, everything fades */
      float green=smoothstep(.0,.1,-h.y),blue=smoothstep(.0,.12,-h.z);
      h.y+=green*.035;h.z+=green*.02;h.y-=blue*.02;h.z+=blue*.05;
      h.yz*=mix(.9,.55,uP[0]);
      c=unoklab(h);
      vec3 lo=vec3(.12,.085,.075)*mix(.6,1.5,uP[0]),hi=vec3(.985,.945,.84);
      c=lo+(hi-lo)*c;
      return split(c,vec3(.0,.0,.012),vec3(.02,.012,-.03));
    }`,
  },
  {
    id: 'sunny', name: 'SUNNY', about: 'Open sunlight pouring in from one side',
    controls: [range('light', 'Sunlight', 55), range('from', 'Sun position', 80)],
    uniforms: (p) => [p.unit('light'), p.unit('from')],
    effects: (p) => ({ bloom: 0.15 + p.unit('light') * 0.3, bloomThreshold: 0.74 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      float ys=luma(soft),Y=max(luma(c),1e-3);
      c*=(Y+.17*pow(1.-ys,2.5)*smoothstep(0.,.1,Y))/Y;
      vec2 d=(uv-vec2(uP[1],-.12))*uUnit;
      float sun=exp(-dot(d,d)*1.9)*uP[0];
      vec3 l=toLinear(c);
      l*=1.13+sun*.55;
      l=l*mix(vec3(1.),vec3(1.1,1.,.8),.55+sun)+vec3(1.,.62,.2)*sun*.17;
      c=toSrgb(l);
      vec3 over=max(c-.86,0.);c=min(c,.86)+.14*(1.-exp(-over/.14));
      vec3 h=oklab(clamp(c,0.,1.));
      h.yz*=1.+.4*(1.-smoothstep(.03,.2,length(h.yz)))*(1.-.5*skin(c));
      return unoklab(h);
    }`,
  },
  {
    id: 'night', name: 'NIGHT', about: 'Day for night: blue hour with the lights on',
    controls: [range('dusk', 'Darkness', 55), range('lights', 'City lights', 55)],
    uniforms: (p) => [p.unit('dusk'), p.unit('lights')],
    effects: (p) => ({ bloom: p.unit('lights') * 0.85, bloomThreshold: 0.52, vignette: 0.28 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      vec3 l=toLinear(c);float y=luma(c);
      /* lights: brighter than their surroundings, or close to white */
      float lamp=smoothstep(.62,.95,max(c.r,max(c.g,c.b)))*smoothstep(-.02,.22,y-luma(soft)+max(0.,y-.8))*(1.-.9*skin(soft))*(1.-.7*skin(c));
      float e=mix(.62,.16,uP[0]);
      vec3 dark=l*e;
      /* eyes lose colour in the dark and lean towards blue */
      float dy=dot(dark,vec3(.12,.6,.28));
      dark=mix(dark,vec3(dy),.42)*vec3(.62,.86,1.62);
      vec3 lit=l*vec3(1.12,.94,.68)*mix(.75,1.5,uP[1]);
      c=toSrgb(mix(dark,lit,lamp*mix(.25,1.,uP[1])));
      c+=vec3(.022,.008,.062)*pow(1.-clamp(luma(c),0.,1.),3.);
      return contrast(c,.16);
    }`,
  },
  {
    id: 'vivid', name: 'VIVID', about: 'Saturated slide film with skin left alone',
    controls: [range('color', 'Colour', 55), range('punch', 'Punch', 45)],
    uniforms: (p) => [p.unit('color'), p.unit('punch')],
    grade: `vec3 grade(vec3 c,vec3 soft){
      vec3 h=oklab(clamp(c,0.,1.));
      float s=skin(c),y=h.x;
      h.x+=(h.x-oklab(clamp(soft,0.,1.)).x)*.3*uP[1];
      h.x=mix(h.x,h.x*h.x*(3.-2.*h.x),uP[1]*.55);
      float ch=length(h.yz),limit=.27;
      float want=ch*(1.+uP[0]*1.25*(1.-.8*s));
      /* approach the limit gradually, so rich colours never go flat */
      float next=want<limit*.6?want:limit*.6+limit*.4*(1.-exp(-(want-limit*.6)/(limit*.4)));
      h.yz*=ch>1e-4?max(next,ch)/ch:1.;
      return unoklab(h);
    }`,
  },
  {
    id: 'cinema', name: 'CINEMA', about: 'Teal shadows, amber light, a projector’s curve',
    controls: [range('grade', 'Grade', 55), range('grain', 'Grain', 0)],
    uniforms: (p) => [p.unit('grade')],
    effects: (p) => ({ grain: p.unit('grain') * 0.8, grainSize: 0.95, halation: 0.12, bloomThreshold: 0.75 }),
    grade: `vec3 film(vec3 x){return ((x*(.22*x+.03)+.002)/(x*(.22*x+.3)+.06))-.0333;}
    vec3 grade(vec3 c,vec3 soft){
      float s=skin(c);
      vec3 l=toLinear(c);
      vec3 f=film(l*3.4)/film(vec3(5.2));
      c=mix(c,toSrgb(f),.72);
      vec3 h=oklab(clamp(c,0.,1.));
      float k=uP[0];
      /* pull hues towards the teal and orange axis */
      vec2 axis=normalize(vec2(.55,.62));
      float along=dot(h.yz,axis);
      h.yz=mix(h.yz,axis*along*1.15,.5*k*(1.-.6*s));
      float sh=pow(1.-clamp(h.x,0.,1.),1.4),hi=smoothstep(.45,1.,h.x);
      h.yz+=vec2(-.052,-.026)*sh*k*(1.-.7*s)+vec2(.016,.042)*hi*k;
      return unoklab(h);
    }`,
  },
  {
    id: 'matte', name: 'MATTE', about: 'Soft ink on uncoated paper',
    controls: [range('lift', 'Black lift', 50), range('smooth', 'Smoothness', 50)],
    uniforms: (p) => [p.unit('lift'), p.unit('smooth')],
    grade: `vec3 grade(vec3 c,vec3 soft){
      /* compress broad tones and leave fine detail, for gentle transitions */
      float Y=max(luma(c),1e-3),b=luma(soft);
      float t=Y+(.5-b)*.3*uP[1];
      c=mix(c+(t-Y),c*(t/Y),.5);
      float lo=.05+.17*uP[0];
      vec3 x=clamp(c,0.,1.);
      x=lo+(.93-lo)*(x+lo*x*(1.-x)*.4);
      x=chroma(x,.74);
      return x+vec3(.004,.0,.008)*(1.-x);
    }`,
  },
  {
    id: 'dream', name: 'DREAM', about: 'Pastel haze and glowing light',
    controls: [range('haze', 'Haze', 50), range('pastel', 'Pastel', 55)],
    uniforms: (p) => [p.unit('haze'), p.unit('pastel')],
    effects: (p) => ({ softness: 0.25 + p.unit('haze') * 0.4, glow: 0.2 + p.unit('haze') * 0.55, bloom: 0.25, bloomThreshold: 0.62 }),
    grade: `vec3 grade(vec3 c,vec3 soft){
      c=mix(c,soft,.12+.18*uP[0]);
      vec3 h=oklab(clamp(c,0.,1.));
      h.x=mix(h.x,.36+h.x*.62,uP[1]*.85);
      h.yz*=1.-.25*uP[1];
      float sh=1.-h.x;
      h.yz+=vec2(.05,-.055)*sh*uP[1]+vec2(.018,.014)*h.x*uP[1];
      return unoklab(h);
    }`,
  },
];

const BY_ID = new Map(FILTERS.map((f) => [f.id, f]));
export const filterDef = (id: FilterId): FilterDef => BY_ID.get(id) ?? FILTERS[0]!;
export const readParams = (f: FilterState): Reader => new Reader(filterDef(f.id), f.params);
