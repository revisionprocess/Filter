/**
 * GLSL sources. Colours are sRGB-encoded unless a name says linear.
 * Everything spatial is expressed relative to the frame, never in pixels,
 * so a small preview and a full-size export look the same.
 */

const HEADER = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 o;
/* This pixel of an input as large as the output. Unlike texture(), which may
   round on every pass, it is exact on all GPUs. */
vec4 here(sampler2D t){return texelFetch(t,ivec2(gl_FragCoord.xy),0);}
`;

export const COMMON = `
const vec3 LUM=vec3(.2126,.7152,.0722);
float luma(vec3 c){return dot(c,LUM);}
vec3 toLinear(vec3 c){c=max(c,0.);return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}
vec3 toSrgb(vec3 c){c=max(c,0.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
vec3 oklab(vec3 c){
  c=toLinear(c);
  vec3 m=vec3(dot(c,vec3(.4122214708,.5363325363,.0514459929)),dot(c,vec3(.2119034982,.6806995451,.1073969566)),dot(c,vec3(.0883024619,.2817188376,.6299787005)));
  m=pow(max(m,0.),vec3(1./3.));
  return vec3(dot(m,vec3(.2104542553,.7936177850,-.0040720468)),dot(m,vec3(1.9779984951,-2.4285922050,.4505937099)),dot(m,vec3(.0259040371,.7827717662,-.8086757660)));
}
vec3 unoklab(vec3 l){
  vec3 m=vec3(l.x+.3963377774*l.y+.2158037573*l.z,l.x-.1055613458*l.y-.0638541728*l.z,l.x-.0894841775*l.y-1.2914855480*l.z);
  m=m*m*m;
  return toSrgb(vec3(dot(m,vec3(4.0767416621,-3.3077115913,.2309699292)),dot(m,vec3(-1.2684380046,2.6097574011,-.3413193965)),dot(m,vec3(-.0041960863,-.7034186147,1.7076147010))));
}
/* S-curve through .5; k>0 adds contrast, k<0 removes it. */
vec3 contrast(vec3 c,float k){
  vec3 x=clamp(c,0.,1.);
  vec3 s=x*x*(3.-2.*x);
  return k>0.?c+(s-x)*k:mix(c,vec3(.5)+(c-.5)*.35,-k);
}
/* Likelihood (0..1) that a colour is skin: warm hue at moderate chroma. */
float skin(vec3 c){
  vec3 l=oklab(clamp(c,0.,1.));
  float h=atan(l.z,l.y),ch=length(l.yz);
  return smoothstep(.55,.2,abs(h-.95))*smoothstep(.015,.04,ch)*smoothstep(.19,.13,ch)*smoothstep(.2,.35,l.x);
}
uvec2 pcg(uvec2 v){
  v=v*1664525u+1013904223u;v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>16u;
  v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>16u;return v;
}
float hash(ivec2 p,float seed){return float(pcg(uvec2(p+ivec2(4096))^uvec2(uint(seed),uint(seed)*2654435761u)).x>>8u)/16777216.;}
/* Smoothed noise in -1..1, resolution independent. */
float noise(vec2 p,float seed){
  ivec2 i=ivec2(floor(p));vec2 f=fract(p);f=f*f*(3.-2.*f);
  float a=hash(i,seed),b=hash(i+ivec2(1,0),seed),c=hash(i+ivec2(0,1),seed),d=hash(i+ivec2(1,1),seed);
  return (mix(mix(a,b,f.x),mix(c,d,f.x),f.y)-.5)*2.;
}
`;

const frag = (body: string, common = true) => HEADER + (common ? COMMON : '') + body;

/** Source photo to finished frame: crop, straighten, rotate, flip, resize. */
export const GEOMETRY = frag(`
uniform sampler2D uTex;uniform mat3 uMatrix;
void main(){
  vec2 p=(uMatrix*vec3(uv,1.)).xy;
  vec2 e=max(fwidth(p),1e-6);
  vec2 inside=clamp(min(p,1.-p)/e+.5,0.,1.);
  o=texture(uTex,clamp(p,0.,1.));
  o.a*=inside.x*inside.y;
}`, false);

export const COPY = frag(`uniform sampler2D uTex;void main(){o=texture(uTex,uv);}`, false);

/** One axis of a Gaussian blur. */
export const GAUSS = frag(`
uniform sampler2D uTex;uniform vec2 uStep;uniform float uSigma;
void main(){
  vec4 s=texture(uTex,uv);float n=1.;
  for(int i=1;i<=14;i++){
    float x=float(i);
    if(x>uSigma*3.)break;
    float w=exp(-x*x/(2.*uSigma*uSigma));
    s+=(texture(uTex,uv+uStep*x)+texture(uTex,uv-uStep*x))*w;n+=2.*w;
  }
  o=s/n;
}`, false);

/** Keeps what is brighter than a threshold, as light for bloom. */
export const BRIGHT = frag(`
uniform sampler2D uTex;uniform float uThreshold;
void main(){
  vec4 c=texture(uTex,uv);
  float m=max(c.r,max(c.g,c.b));
  float k=smoothstep(uThreshold,min(1.,uThreshold+.3),m);
  o=vec4(toLinear(c.rgb)*k*k*c.a,1.);
}`);

export const MIX = frag(`
uniform sampler2D uA,uB,uMask;uniform float uAmount,uUseMask,uInvert;
void main(){
  float m=texture(uMask,uv).r;
  m=mix(1.,mix(m,1.-m,uInvert),uUseMask)*uAmount;
  vec4 a=here(uA),b=here(uB);
  o=mix(a,b,m);
}`, false);

export const DENOISE = frag(`
uniform sampler2D uTex;uniform vec2 uStep;uniform float uAmount;
void main(){
  vec4 c=here(uTex);
  float y=luma(c.rgb),sy=mix(.015,.09,uAmount),sc=mix(.05,.2,uAmount);
  float ys=y,yn=1.;vec3 cs=c.rgb-y;float cn=1.;
  for(int j=-3;j<=3;j++)for(int i=-3;i<=3;i++){
    if(i==0&&j==0)continue;
    vec2 d=vec2(i,j);
    vec3 s=texture(uTex,uv+d*uStep).rgb;
    float sl=luma(s),g=exp(-dot(d,d)/9.);
    float w=g*exp(-(sl-y)*(sl-y)/(2.*sy*sy));
    ys+=sl*w;yn+=w;
    vec3 dc=(s-sl)-(c.rgb-y);
    w=g*exp(-dot(dc,dc)/(2.*sc*sc))*exp(-(sl-y)*(sl-y)/(8.*sy*sy));
    cs+=(s-sl)*w;cn+=w;
  }
  o=vec4(mix(c.rgb,vec3(ys/yn)+cs/cn,min(1.,uAmount*3.)),c.a);
}`);

/** All manual light, colour and detail adjustments in one pass. */
export const DEVELOP = frag(`
uniform sampler2D uTex,uFine,uMedium,uLarge,uCurve;
uniform float uExposure,uBrightness,uContrast,uHighlights,uShadows,uWhites,uBlacks,uGamma;
uniform float uSaturation,uVibrance,uTemperature,uTint,uHue,uSharpness,uClarity,uTexture;
uniform float uUseCurve,uUseHsl;
uniform vec3 uHsl[8];
const float HUES[9]=float[9](0.,30.,60.,120.,180.,230.,275.,320.,360.);
vec3 rgb2hsl(vec3 c){
  float a=max(c.r,max(c.g,c.b)),b=min(c.r,min(c.g,c.b)),l=(a+b)*.5,d=a-b;
  if(d<1e-5)return vec3(0.,0.,l);
  float s=d/(1.-abs(2.*l-1.)+1e-5),h=a==c.r?mod((c.g-c.b)/d,6.):a==c.g?(c.b-c.r)/d+2.:(c.r-c.g)/d+4.;
  return vec3(h*60.,min(s,1.),l);
}
vec3 hsl2rgb(vec3 h){
  vec3 k=mod(vec3(0.,8.,4.)+h.x/30.,12.);
  return h.z-h.y*min(h.z,1.-h.z)*max(vec3(-1.),min(min(k-3.,9.-k),vec3(1.)));
}
void main(){
  vec4 t=here(uTex);vec3 c=t.rgb;
  float y=luma(c);
  float fine=luma(texture(uFine,uv).rgb),medium=luma(texture(uMedium,uv).rgb),large=luma(texture(uLarge,uv).rgb);
  /* detail */
  float mid=1.-pow(abs(2.*clamp(y,0.,1.)-1.),2.);
  float d=(y-fine)*uSharpness*2.4+(y-medium)*uTexture*1.4+clamp(y-large,-.35,.35)*uClarity*.75*mid;
  c+=d;
  /* white balance and exposure, in linear light */
  if(uTemperature!=0.||uTint!=0.||uExposure!=0.){
    vec3 l=toLinear(c);
    vec3 wb=exp(vec3(uTemperature*.38+uTint*.13,-uTint*.22,-uTemperature*.5+uTint*.13));
    l*=wb/dot(wb,LUM);
    l*=exp2(uExposure*2.5);
    c=toSrgb(l);
    /* shoulder: roll off instead of clipping hard */
    vec3 over=max(c-.85,0.);
    c=min(c,.85)+(uExposure>0.||uTemperature!=0.||uTint!=0.?.15*(1.-exp(-over/.15))*step(1e-6,over):over);
  }
  if(uBrightness!=0.)c=pow(max(c,0.),vec3(exp2(-uBrightness*.9)));
  if(uGamma!=1.)c=pow(max(c,0.),vec3(1./uGamma));
  /* tone regions follow a partly blurred luminance, which keeps local contrast */
  if(uHighlights!=0.||uShadows!=0.){
    float Y=luma(c),g=clamp(mix(Y,large,.35),0.,1.);
    float sh=uShadows*pow(1.-g,3.)*.55*(1.-exp(-Y*14.)*.6);
    float hi=uHighlights*smoothstep(.35,1.,g)*.34;
    float Y2=max(0.,Y+sh*(1.-Y)*(uShadows>0.?1.:Y*2.2)+hi*(uHighlights>0.?(1.-Y)*2.2:Y));
    c=mix(c+(Y2-Y),c*(Y2/max(Y,1e-3)),smoothstep(0.,.12,Y));
  }
  if(uBlacks!=0.||uWhites!=0.){
    float b=-uBlacks*.18,w=1.-uWhites*.22;
    c=(c-b)/(w-b);
  }
  if(uContrast!=0.)c=contrast(c,uContrast);
  if(uUseCurve>.5){
    vec3 q=clamp(c,0.,1.)*(255./256.)+.5/256.;
    c=vec3(texture(uCurve,vec2(q.r,.5)).r,texture(uCurve,vec2(q.g,.5)).g,texture(uCurve,vec2(q.b,.5)).b);
  }
  if(uUseHsl>.5){
    vec3 h=rgb2hsl(clamp(c,0.,1.));vec3 a=vec3(0.);
    for(int i=0;i<8;i++)if(h.x>=HUES[i]&&h.x<=HUES[i+1]){
      float f=smoothstep(0.,1.,(h.x-HUES[i])/(HUES[i+1]-HUES[i]));
      a=mix(uHsl[i],uHsl[(i+1)%8],f);
    }
    float k=smoothstep(.02,.15,h.y);
    h.x=mod(h.x+a.x*30.*k+360.,360.);
    float Y=luma(c);
    c=hsl2rgb(vec3(h.x,clamp(h.y*(1.+a.y*k),0.,1.),h.z));
    c+=(Y-luma(c))+a.z*.3*k*min(1.,h.y*1.5)*(1.-abs(2.*Y-1.)*.5);
  }
  if(uSaturation!=0.||uVibrance!=0.||uHue!=0.){
    vec3 l=oklab(clamp(c,0.,1.));
    float ch=length(l.yz);
    float s=1.+uSaturation*(uSaturation>0.?1.1:1.);
    float v=uVibrance*(uVibrance>0.?(1.-smoothstep(.02,.26,ch))*(1.-.6*skin(c))*1.1:.75);
    l.yz*=max(0.,s*(1.+v));
    float a=uHue*3.14159265;
    l.yz=mat2(cos(a),sin(a),-sin(a),cos(a))*l.yz;
    c=unoklab(l);
  }
  o=vec4(clamp(c,0.,1.),t.a);
}`);

/** Wraps a filter's `grade` function. `soft` is the frame blurred broadly. */
export const gradeShader = (body: string) => frag(`
uniform sampler2D uTex,uSoft;uniform float uAmount;uniform vec3 uStats;uniform float uP[4];uniform vec2 uUnit;
vec3 split(vec3 c,vec3 sh,vec3 hi){float y=clamp(luma(c),0.,1.);return c+sh*(1.-y)*(1.-y)+hi*y*y;}
vec3 chroma(vec3 c,float k){vec3 l=oklab(clamp(c,0.,1.));l.yz*=k;return unoklab(l);}
${body}
void main(){
  vec4 t=here(uTex);
  vec3 g=grade(t.rgb,texture(uSoft,uv).rgb);
  o=vec4(clamp(mix(t.rgb,g,uAmount),0.,1.),t.a);
}`);

/** Lens, light and film effects, in the order light would meet them. */
export const EFFECTS = frag(`
uniform sampler2D uTex,uSoft,uBloom,uGlow,uStamp,uArtifacts,uArtifactsRef;
uniform vec2 uUnit;uniform float uSeed;
uniform float uDistortion,uAberration,uSoftness,uBloomAmount,uGlowAmount,uFade,uVignette;
uniform float uGrain,uGrainSize,uGrainColor,uLeakAmount,uHalation,uSpecks,uJpeg,uStampAmount;
uniform vec4 uStampRect;uniform vec4 uLeaks[4];uniform vec3 uLeakColors[4];
vec2 warp(vec2 p,float ca){
  vec2 q=(p-.5)*uUnit*2.;
  float r2=dot(q,q),m=dot(uUnit,uUnit);
  float k=uDistortion*.35;
  float s=k>0.?(1.+k*r2)/(1.+k*m):1.+k*r2/m*.8;
  return .5+q*s*(1.-ca*.012*(r2/m))/(uUnit*2.);
}
void main(){
  vec2 p=warp(uv,0.);
  vec4 t=texture(uTex,p);
  vec3 c=t.rgb;
  if(uAberration>0.){
    c.r=texture(uTex,warp(uv,-uAberration)).r;
    c.b=texture(uTex,warp(uv,uAberration)).b;
  }
  if(uSoftness>0.)c=mix(c,texture(uSoft,p).rgb,uSoftness);
  if(uJpeg>0.)c+=(texture(uArtifacts,p).rgb-texture(uArtifactsRef,p).rgb)*uJpeg;
  if(uGlowAmount>0.){
    vec3 g=texture(uGlow,p).rgb;
    c=mix(c,1.-(1.-c)*(1.-g*.75),uGlowAmount);
  }
  if(uBloomAmount>0.||uHalation>0.){
    vec3 b=texture(uBloom,p).rgb;
    vec3 l=toLinear(c)+b*uBloomAmount*1.6+luma(b)*vec3(1.,.22,.06)*uHalation;
    c=toSrgb(l);
    vec3 over=max(c-.9,0.);c=min(c,.9)+.1*(1.-exp(-over/.1));
  }
  if(uLeakAmount>0.){
    vec3 leak=vec3(0.);
    for(int i=0;i<4;i++){
      vec2 d=(uv-uLeaks[i].xy)*uUnit;
      float a=uLeaks[i].w;
      d=mat2(cos(a),-sin(a),sin(a),cos(a))*d;d.x*=.42;
      float r=length(d)/uLeaks[i].z+noise(uv*uUnit*3.+float(i)*7.,uSeed)*.12;
      leak+=uLeakColors[i]*exp(-r*r*2.6);
    }
    c=1.-(1.-clamp(c,0.,1.))*(1.-clamp(leak*uLeakAmount,0.,1.));
  }
  if(uFade>0.)c=mix(c,c*.78+vec3(.115,.112,.12),uFade);
  if(uVignette!=0.){
    vec2 q=(uv-.5)*uUnit*2./length(uUnit);
    /* half round, half following the frame */
    float r=mix(length(q),length((uv-.5)*2.)/1.41421356,.5);
    float v=smoothstep(.28,1.08,r);
    c=uVignette>0.?toSrgb(toLinear(c)*mix(1.,.1,v*uVignette)):mix(c,vec3(1.),-uVignette*v*.85);
  }
  if(uSpecks>0.){
    for(int i=0;i<14;i++){
      vec2 s=vec2(hash(ivec2(i,1),uSeed),hash(ivec2(i,2),uSeed));
      vec2 d=(uv-s)*uUnit;
      float kind=hash(ivec2(i,3),uSeed),a=hash(ivec2(i,4),uSeed)*6.283;
      d=mat2(cos(a),-sin(a),sin(a),cos(a))*d;
      d.y+=d.x*d.x*(kind-.5)*60.;
      float len=kind>.6?.012*kind:.0011;
      float m=smoothstep(.0011,.0003,abs(d.y))*smoothstep(len,len*.7,abs(d.x));
      c=mix(c,vec3(kind>.3?.95:.05),m*uSpecks*(.35+.5*hash(ivec2(i,5),uSeed)));
    }
  }
  if(uStampAmount>0.){
    vec2 q=(uv-uStampRect.xy)/uStampRect.zw;
    if(all(greaterThanEqual(q,vec2(0.)))&&all(lessThanEqual(q,vec2(1.)))){
      vec4 s=texture(uStamp,q);
      c=mix(c,1.-(1.-c)*(1.-s.rgb),uStampAmount);
    }
  }
  if(uGrain>0.){
    vec2 g=uv*uUnit*1150./uGrainSize;
    float y=clamp(luma(c),0.,1.);
    float w=uGrain*.2*(.35+1.3*sqrt(y*(1.-y)));
    float m=noise(g,uSeed)*.75+noise(g*2.03+11.,uSeed+1.)*.5;
    vec3 n=vec3(m);
    if(uGrainColor>0.)n=mix(n,vec3(noise(g+31.,uSeed+2.),noise(g+57.,uSeed+3.),noise(g+83.,uSeed+4.))*1.25,uGrainColor);
    c+=n*w;
  }
  o=vec4(clamp(c,0.,1.),t.a);
}`);

/** Directional or radial motion blur. Run twice, the second pass filling gaps. */
export const MOTION = frag(`
uniform sampler2D uTex,uMask;
uniform vec2 uUnit,uDirection;uniform float uZoom,uLength,uStreaks,uSplit,uKeep;
void main(){
  vec2 v=mix(uDirection,(uv-.5)*uUnit*1.6,uZoom)*uLength/uUnit;
  vec3 s=vec3(0.),n=vec3(1e-5);float a=0.,an=0.;
  for(int i=0;i<32;i++){
    float k=(float(i)+.5)/32.-.5;
    vec2 p=clamp(uv+v*k,0.,1.);
    vec4 c=texture(uTex,p);
    vec3 l=toLinear(c.rgb);
    /* the subject must not smear into the background */
    float w=1.-uKeep*texture(uMask,p).r*.985;
    w*=1.+uStreaks*pow(max(l.r,max(l.g,l.b)),2.)*7.;
    /* each colour favours a different part of the path */
    vec3 ch=w*(1.+uSplit*vec3(-k,0.,k)*1.8);
    s+=l*ch;n+=ch;a+=c.a*w;an+=w;
  }
  o=vec4(toSrgb(s/n),a/max(an,1e-5));
}`);

/** Disc-shaped lens blur that ignores the in-focus subject. */
export const BOKEH = frag(`
uniform sampler2D uTex,uMask;uniform vec2 uUnit;uniform float uRadius;
void main(){
  vec3 s=vec3(0.);float n=0.;
  float here=1.-texture(uMask,uv).r;
  for(int i=0;i<72;i++){
    float r=sqrt((float(i)+.5)/72.),a=float(i)*2.39996323;
    vec2 p=clamp(uv+vec2(cos(a),sin(a))*r*uRadius/uUnit,0.,1.);
    vec3 l=toLinear(texture(uTex,p).rgb);
    float w=(1.-texture(uMask,p).r)*(1.+4.*pow(luma(l),3.));
    w+=1e-4;
    s+=l*w;n+=w;
  }
  o=vec4(toSrgb(s/n),here);
}`);

/** Elliptical focus area used until a subject has been selected. */
export const FOCUS = frag(`
uniform vec2 uUnit;
void main(){vec2 d=(uv-vec2(.5,.52))/(vec2(.3,.4)*min(uUnit.x,uUnit.y)/uUnit);o=vec4(vec3(smoothstep(1.35,.75,length(d))),1.);}`, false);

/** Sharp subject over the blurred background, with light retouching. */
export const PORTRAIT = frag(`
uniform sampler2D uTex,uBlur,uSoft,uMask;uniform float uAmount,uEnhance;
void main(){
  vec4 t=here(uTex);
  float m=smoothstep(.08,.92,texture(uMask,uv).r);
  vec3 c=t.rgb,soft=texture(uSoft,uv).rgb;
  vec3 e=c+(luma(soft)-luma(c))*.45*skin(c);
  e=1.-pow(1.-clamp(e,0.,1.),vec3(1.12));
  e=contrast(e,.12);
  c=mix(c,e,uEnhance*uAmount);
  vec3 b=texture(uBlur,uv).rgb*mix(1.,.94,uEnhance*uAmount);
  o=vec4(mix(b,c,m),t.a);
}`);

/** Kuwahara filter: flattens texture while keeping edges. */
export const FLATTEN = frag(`
uniform sampler2D uTex;uniform vec2 uStep;
void main(){
  vec3 best=vec3(0.);float low=1e9;
  for(int q=0;q<4;q++){
    vec2 s=vec2(q%2==0?-1.:1.,q<2?-1.:1.);
    vec3 m=vec3(0.),v=vec3(0.);
    for(int j=0;j<=3;j++)for(int i=0;i<=3;i++){vec3 c=texture(uTex,uv+vec2(i,j)*s*uStep).rgb;m+=c;v+=c*c;}
    m/=16.;v=abs(v/16.-m*m);
    float e=v.r+v.g+v.b;
    if(e<low){low=e;best=m;}
  }
  o=vec4(best,here(uTex).a);
}`, false);

const NEAREST = `
uniform vec3 uCentres[8];uniform int uCount;uniform float uThreshold,uSpread;
int nearest(vec3 c,float bias){
  vec3 l=oklab(c);
  l.x=.5+(l.x-.5)*uSpread+uThreshold+bias;
  int k=0;float d=1e9;
  for(int i=0;i<uCount;i++){vec3 e=l-uCentres[i];float q=dot(e,e*vec3(1.,1.6,1.6));if(q<d){d=q;k=i;}}
  return k;
}`;

/** Assigns every pixel to a palette entry; the index is stored in red. */
export const LABEL = frag(`uniform sampler2D uTex;${NEAREST}
void main(){vec4 t=here(uTex);o=vec4((float(nearest(t.rgb,0.))+.5)/8.,0.,0.,1.);}`);

/** Majority vote over labels: removes specks and smooths outlines. */
export const VOTE = frag(`
uniform sampler2D uTex;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),m=textureSize(uTex,0)-1;
  float v[8]=float[8](0.,0.,0.,0.,0.,0.,0.,0.);
  for(int j=-2;j<=2;j++)for(int i=-2;i<=2;i++){
    int k=int(texelFetch(uTex,clamp(p+ivec2(i,j),ivec2(0),m),0).r*8.);
    v[k]+=1./(1.+float(i*i+j*j)*.25);
  }
  int b=0;for(int k=1;k<8;k++)if(v[k]>v[b])b=k;
  o=vec4((float(b)+.5)/8.,0.,0.,1.);
}`, false);

/** Draws flat colour regions with crisp, smooth outlines at any resolution. */
export const POSTER = frag(`uniform sampler2D uTex,uLabels,uSource;${NEAREST}
uniform vec3 uColors[8];uniform int uHide;uniform float uAmount,uDither;uniform vec2 uUnit;
void main(){
  vec4 t=here(uTex);
  float v[8]=float[8](0.,0.,0.,0.,0.,0.,0.,0.);
  int a=0,b=0;float edge=1.;
  if(uDither>0.){
    ivec2 g=ivec2(floor(uv*uUnit*720.));
    int x=g.x&7,y=g.y&7,q=x^y;
    float d=float(((q&1)<<5)|((y&1)<<4)|((q&2)<<2)|((y&2)<<1)|((q&4)>>1)|((y&4)>>2))/64.-.49;
    vec2 centre=(vec2(g)+.5)/(uUnit*720.);
    a=b=nearest(texture(uSource,clamp(centre,0.,1.)).rgb,d*uDither);
  }else{
    vec2 size=vec2(textureSize(uLabels,0)),p=uv*size-.5,f=fract(p);ivec2 i0=ivec2(floor(p)),m=ivec2(size)-1;
    for(int j=-1;j<=2;j++)for(int i=-1;i<=2;i++){
      int k=int(texelFetch(uLabels,clamp(i0+ivec2(i,j),ivec2(0),m),0).r*8.);
      vec2 d=vec2(i,j)-f;
      v[k]+=exp(-dot(d,d)*1.15)*(1.-smoothstep(1.4,2.,max(abs(d.x),abs(d.y))));
    }
    for(int k=1;k<8;k++)if(v[k]>v[a])a=k;
    b=a==0?1:0;
    for(int k=0;k<8;k++)if(k!=a&&v[k]>v[b])b=k;
    /* one-pixel antialiased outline */
    float px=size.x*fwidth(uv.x);
    edge=v[b]>0.?clamp(.5+(v[a]-v[b])/max(px*1.3,1e-4)*.5,.5,1.):1.;
  }
  vec4 ca=vec4(uColors[a],a==uHide?0.:1.),cb=vec4(uColors[b],b==uHide?0.:1.);
  float al=mix(cb.a,ca.a,edge);
  vec3 c=al>0.?mix(cb.rgb*cb.a,ca.rgb*ca.a,edge)/al:ca.rgb;
  o=vec4(mix(t.rgb,c,uAmount),t.a*mix(1.,al,uAmount));
}`);

/**
 * JPEG compression in the frequency domain: an 8x8 DCT, quantisation, and the
 * inverse, one axis per pass. Produces real block and ringing artefacts.
 */
export const DCT = frag(`
uniform sampler2D uTex;uniform ivec2 uAxis;uniform float uInverse,uQuantise;
const float PI=3.14159265;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy),m=textureSize(uTex,0)-1;
  int n=uAxis.x==1?p.x:p.y,k=n&7;
  ivec2 start=p-uAxis*k;vec3 s=vec3(0.);
  for(int i=0;i<8;i++){
    vec3 c=texelFetch(uTex,min(start+uAxis*i,m),0).rgb;
    if(uInverse<.5&&uAxis.x==1){float y=dot(c,vec3(.299,.587,.114));c=vec3(y-.5,(c.b-y)*.564,(c.r-y)*.713);}
    int f=uInverse>.5?i:k,x=uInverse>.5?k:i;
    s+=c*cos((2.*float(x)+1.)*float(f)*PI/16.)*(f==0?.35355339:.5);
  }
  if(uQuantise>0.){
    float r=float((p.x&7)+(p.y&7));
    vec3 q=vec3(.05+.032*r,.12+.05*r,.12+.05*r)*uQuantise;
    s=floor(s/q+.5)*q;
  }
  if(uInverse>.5&&uAxis.x==1){float y=s.x+.5;s=vec3(y+1.402*s.z,y-.344*s.y-.714*s.z,y+1.772*s.y);}
  o=vec4(s,1.);
}`, false);

/** Final compositing: background removal or replacement, then 8-bit dither. */
export const FINISH = frag(`
uniform sampler2D uTex,uMask;uniform float uMode;uniform vec3 uColor;
void main(){
  vec4 c=here(uTex);
  float m=texture(uMask,uv).r;m=smoothstep(.04,.96,m);
  /* Only in-between values are dithered. Exact 8-bit values stay exact: the .15 margin
     covers half floats, which are up to .125 of a level off where a GPU truncates. */
  c.rgb+=(hash(ivec2(gl_FragCoord.xy),7.)-.5)*.7/255.;
  if(uMode>1.5)c=vec4(mix(uColor,c.rgb,m*c.a),1.);
  else if(uMode>.5)c.a*=m;
  o=c;
}`);

/** Draws the finished frame on the workspace. */
export const VIEW = frag(`
uniform sampler2D uTex,uOriginal,uMask;
uniform vec4 uRect;uniform vec2 uCanvas;uniform float uSplit,uOverlay,uDpr,uPixelated,uCropView;
void main(){
  vec2 s=vec2(uv.x,1.-uv.y)*uCanvas;
  vec2 p=(s-uRect.xy)/uRect.zw;
  vec3 desk=vec3(.0862);
  if(any(lessThan(p,vec2(0.)))||any(greaterThan(p,vec2(1.)))){o=vec4(desk,1.);return;}
  vec2 q=p;
  if(uPixelated>.5){vec2 z=vec2(textureSize(uTex,0));q=(floor(p*z)+.5)/z;}
  vec4 c=p.x<uSplit?texture(uOriginal,q):texture(uTex,q);
  vec2 k=floor(s/(9.*uDpr));
  vec3 check=mix(vec3(.21),vec3(.29),mod(k.x+k.y,2.));
  c.rgb=mix(uCropView>.5?desk:check,c.rgb,c.a);
  if(uOverlay>0.){
    float m=texture(uMask,p).r;
    c.rgb=mix(c.rgb,vec3(luma(c.rgb))*.35+vec3(.6,.1,.08),m*.62*uOverlay);
  }
  if(uSplit>0.&&uSplit<1.){
    float d=abs(s.x-(uRect.x+uRect.z*uSplit));
    c.rgb=mix(vec3(1.),c.rgb,smoothstep(.5*uDpr,1.*uDpr,d));
  }
  o=vec4(c.rgb,1.);
}`);

/** Moves a mask from source space into the frame. */
export const MASK_COPY = frag(`uniform sampler2D uTex;uniform mat3 uMatrix;
void main(){vec2 p=(uMatrix*vec3(uv,1.)).xy;o=vec4(texture(uTex,clamp(p,0.,1.)).rrr,1.);}`, false);
