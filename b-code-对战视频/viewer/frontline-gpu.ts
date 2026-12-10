/* Both projections classify the uploaded control fields after the shared inverse warp.
   The domain mask clips country coverage. Contact and highlight layers are sampled in world coordinates.
   Advancing frontlines render a speed-reactive leading-edge glow and ambient illumination (default preset 3;
   presets 0-5 selectable via __nomosGlowStyle or ?glowStyle=). */
import type {Bounds,Camera,FractalModel,GridModel,MapState,PackedDomainMask,Point,Scene} from '../contracts/battle-types.js';
import {packDomainMask} from './control-zones.js';
import {PROVINCE_FLASH_SECONDS,TIER3_FADE_SECONDS} from './spatial-control.js';
import {CONTROL_PAINT_STRIDE,controlPaintSize} from '../contracts/frozen-control.js';
import {resizeMaskStencil} from '../../../2026-052-NomosCore/b-code-图引擎/src/stencil-mask.js';
import {NomosMapFractalGLSL,NomosMapFractalView} from '../../../2026-052-NomosCore/b-code-图引擎/src/fractal.js';
import {EARTH_R,MERCATOR_WORLD_WIDTH,NomosGlobeGLSL,NomosGlobeUniforms,type GlobeFrame} from '../../../2026-052-NomosCore/b-code-图引擎/src/globe.js';

const SAMPLE_FIELD=`
vec4 wCubic(float t){
 float t2=t*t,t3=t2*t;
 return vec4(-.5*t+t2-.5*t3,1.-2.5*t2+1.5*t3,.5*t+2.*t2-1.5*t3,-.5*t2+.5*t3);
}
vec4 sampleField(sampler2D field,vec2 uv){
 ivec2 size=textureSize(field,0);
 vec2 c=clamp(uv,0.,1.)*vec2(size-1);
 ivec2 i=ivec2(floor(c));
 vec2 f=c-vec2(i);
 vec4 wx=wCubic(f.x),wy=wCubic(f.y);
 int x0=max(0,i.x-1),x1=i.x,x2=min(size.x-1,i.x+1),x3=min(size.x-1,i.x+2);
 int y0=max(0,i.y-1),y1=i.y,y2=min(size.y-1,i.y+1),y3=min(size.y-1,i.y+2);
 vec4 r0=wx.x*texelFetch(field,ivec2(x0,y0),0)+wx.y*texelFetch(field,ivec2(x1,y0),0)+wx.z*texelFetch(field,ivec2(x2,y0),0)+wx.w*texelFetch(field,ivec2(x3,y0),0);
 vec4 r1=wx.x*texelFetch(field,ivec2(x0,y1),0)+wx.y*texelFetch(field,ivec2(x1,y1),0)+wx.z*texelFetch(field,ivec2(x2,y1),0)+wx.w*texelFetch(field,ivec2(x3,y1),0);
 vec4 r2=wx.x*texelFetch(field,ivec2(x0,y2),0)+wx.y*texelFetch(field,ivec2(x1,y2),0)+wx.z*texelFetch(field,ivec2(x2,y2),0)+wx.w*texelFetch(field,ivec2(x3,y2),0);
 vec4 r3=wx.x*texelFetch(field,ivec2(x0,y3),0)+wx.y*texelFetch(field,ivec2(x1,y3),0)+wx.z*texelFetch(field,ivec2(x2,y3),0)+wx.w*texelFetch(field,ivec2(x3,y3),0);
 return wy.x*r0+wy.y*r1+wy.z*r2+wy.w*r3;
}`;

type DomainGroup=PackedDomainMask['groups'][number];
function outsideMaskView(bounds:Bounds,view:Bounds){
 return bounds[2]<view[0]||bounds[0]>view[2]||bounds[3]<view[1]||bounds[1]>view[3];
}

export class FrontlineGPU{
 canvas:HTMLCanvasElement;
 gl:WebGL2RenderingContext;
 maskProgram:WebGLProgram;
 texA:WebGLTexture;
 texB:WebGLTexture;
 texEnv:WebGLTexture;
 texGuide:WebGLTexture;
 texSea:WebGLTexture;
 private hasSea=false;
 private paintTextures: [WebGLTexture, WebGLTexture];
 private paintFbo: WebGLFramebuffer;
 private paintProgram: WebGLProgram;
 private paintSizeUniform: WebGLUniformLocation | null;
 private paintVao: WebGLVertexArrayObject;
 private paintBuffer: WebGLBuffer;
 private paintSize: [number, number] = [1, 1];
 private allocatedPaintSize: [string, string] = ['', ''];
 private hasPaint: [boolean, boolean] = [false, false];
 private lastPaint?: Float32Array;
 private lastPaintRevision?: number;
 private lastHighlightAt?: number;
 private simulationTime=0;
 private floatPaint: boolean;
 maskFbo:WebGLFramebuffer;
 maskTex:WebGLTexture;
 maskRb:WebGLRenderbuffer;
 maskW=0;
 maskH=0;
 domainVao:WebGLVertexArrayObject;
 domainVbo:WebGLBuffer;
 domainRings:DomainGroup[]=[];
 domainExceedsGrid=false;
 domainFullBounds:Bounds=[0,0,1,1];
 domainOrigin:[number,number]=[0,0];
 private fieldProgram:WebGLProgram;
 private fieldVao:WebGLVertexArrayObject;
 private fieldInput:WebGLBuffer;
 private fieldOutput:WebGLBuffer[];
 private fieldFeedback:WebGLTransformFeedback;
 width=0;
 height=0;
 metric=1;
 guidanceId='';
 hasGuidance=false;
 guideBounds:[number,number,number,number]=[0,0,1,1];
 guideSize:[number,number]=[1,1];
 guideSpacing=1;
 uLoc:Record<string,WebGLUniformLocation|null>={};
 flatCols=new Float32Array(18);
 lastMaskKey='';
 private fieldUploaded=false;
 private readonly maxTextureSize:number;
 private surfaceProgram:WebGLProgram;
 private surfaceUniforms:Record<string,WebGLUniformLocation|null>;
 surfaceBakes=0;
 private bakedMaskOrigin:{x:number;y:number;scale:number}|null=null;
 private bakedMaskW=0;
 private bakedMaskH=0;
 private bakedDomainOriginKey='';
 bakedInteractiveLowRes=false;

 constructor(){
  this.canvas=document.createElement('canvas');
  const gl=this.canvas.getContext('webgl2',{depth: false, alpha:true,antialias:false,premultipliedAlpha:false,preserveDrawingBuffer:true});
  if(!gl)throw Error('WebGL2 unavailable');
  this.gl=gl;
  this.maxTextureSize=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compile=(type:number,src:string)=>{
   const s=gl.createShader(type)!;
   gl.shaderSource(s,src);
   gl.compileShader(s);
   if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s)||'shader');
   return s;
  };
  const mp=this.maskProgram=gl.createProgram()!;
  gl.attachShader(mp,compile(gl.VERTEX_SHADER,`#version 300 es
   precision highp float;
   layout(location=0) in vec2 aPos;
   uniform vec2 uOffset,uHalfSpan;
   void main(){gl_Position=vec4((aPos+uOffset)/uHalfSpan,0.0,1.0);}`));
  gl.attachShader(mp,compile(gl.FRAGMENT_SHADER,`#version 300 es
   precision highp float;
   uniform vec4 uMaskColor;
   out vec4 fragColor;
   void main(){fragColor=uMaskColor;}`));
  gl.linkProgram(mp);
  if(!gl.getProgramParameter(mp,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(mp)||'mask link');

  // The worker transfers five floats per cell. Split these on-device so the
  // surface shader can keep using vector texture fetches for cubic sampling.
  const pack=this.fieldProgram=gl.createProgram()!;
  gl.attachShader(pack,compile(gl.VERTEX_SHADER,`#version 300 es
   layout(location=0) in vec3 front;
   layout(location=1) in vec2 unbreached;
   out vec4 fieldA;
   out vec2 fieldB;
   void main(){fieldA=vec4(front,1.);fieldB=unbreached;gl_Position=vec4(0.,0.,0.,1.);}`));
  gl.attachShader(pack,compile(gl.FRAGMENT_SHADER,`#version 300 es
   precision mediump float;
   out vec4 color;
   void main(){color=vec4(0.);}`));
  gl.transformFeedbackVaryings(pack,['fieldA','fieldB'],gl.SEPARATE_ATTRIBS);
  gl.linkProgram(pack);
  if(!gl.getProgramParameter(pack,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(pack)||'field pack link');
  this.fieldInput=gl.createBuffer()!;
  this.fieldFeedback=gl.createTransformFeedback()!;
  this.fieldOutput=[gl.createBuffer()!,gl.createBuffer()!];
  this.fieldVao=gl.createVertexArray()!;
  gl.bindVertexArray(this.fieldVao);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.fieldInput);
  gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,20,0);
  gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,2,gl.FLOAT,false,20,12);

  this.domainVao=gl.createVertexArray()!;gl.bindVertexArray(this.domainVao);
  this.domainVbo=gl.createBuffer()!;gl.bindBuffer(gl.ARRAY_BUFFER,this.domainVbo);
  gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);

  gl.bindVertexArray(null);

  this.maskFbo=gl.createFramebuffer()!;
  this.maskTex=gl.createTexture()!;gl.bindTexture(gl.TEXTURE_2D,this.maskTex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  this.maskRb=gl.createRenderbuffer()!;

  const mkTex=()=>{
   const t=gl.createTexture()!;
   gl.bindTexture(gl.TEXTURE_2D,t);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   return t;
  };
  this.texA=mkTex();this.texB=mkTex();this.texEnv=mkTex();this.texGuide=mkTex();
  this.texSea=gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D,this.texSea);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  this.paintTextures=[mkTex(),mkTex()];
  for(const texture of this.paintTextures){
   gl.bindTexture(gl.TEXTURE_2D,texture);
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1,1,0,gl.RGBA,gl.FLOAT,null);
  }
  this.floatPaint=!!gl.getExtension('EXT_color_buffer_float');
  this.paintFbo=gl.createFramebuffer()!;
  this.paintVao=gl.createVertexArray()!;
  this.paintBuffer=gl.createBuffer()!;
  const paint=this.paintProgram=gl.createProgram()!;
  gl.attachShader(paint,compile(gl.VERTEX_SHADER,`#version 300 es
   layout(location=0) in vec3 run;
   layout(location=1) in vec4 value;
   uniform vec2 size;
   flat out vec4 paintValue;
   void main(){
    vec2 edge=vec2((gl_VertexID&1)==0?run.x:run.y,run.z+float(gl_VertexID>>1));
    gl_Position=vec4(edge/size*2.-1.,0.,1.);
    paintValue=value;
   }`));
  gl.attachShader(paint,compile(gl.FRAGMENT_SHADER,`#version 300 es
   precision highp float;
   flat in vec4 paintValue;
   out vec4 color;
   void main(){color=paintValue;}`));
  gl.linkProgram(paint);
  if(!gl.getProgramParameter(paint,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(paint)||'spatial paint link');
  this.paintSizeUniform=gl.getUniformLocation(paint,'size');

  this.uLoc.mOffset=gl.getUniformLocation(mp,'uOffset');
  this.uLoc.mHalfSpan=gl.getUniformLocation(mp,'uHalfSpan');
  this.uLoc.mColor=gl.getUniformLocation(mp,'uMaskColor');

  const surface=this.surfaceProgram=gl.createProgram()!;
  gl.attachShader(surface,compile(gl.VERTEX_SHADER,`#version 300 es
   void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`));
  gl.attachShader(surface,compile(gl.FRAGMENT_SHADER,`#version 300 es
   precision highp float;
   uniform sampler2D fieldA, fieldB, envField, domainMask, controlTexture, highlightTexture, seaField;
   uniform vec2 resolution, center, maskOffset, span, gridSpan;
   uniform float pixel, opacity, stripePeriod, stripeWidth, cellMetres, metricScale, simulationTime;
   uniform bool useDomainMask, hasControl, hasHighlight, drawDomainOutline, hasSea;
   uniform int uGlowStyle;
   uniform vec3 colors[6];
   out vec4 color;
   ${NomosGlobeGLSL}
   ${NomosMapFractalGLSL}
   ${SAMPLE_FIELD}
   float domainAt(vec2 uv){
    if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))return 0.;
    return texture(domainMask,uv).r;
   }
   float hatchIntegral(float distance, float period, float width){
    float cycle=floor(distance/period);
    return cycle*width+clamp(distance-cycle*period,0.,width);
   }
   float fractalPhi(float rawPhi, float phiInit, float dPhiBase, float edgeBand, float cellGround){
    if(dPhiBase==0.)return rawPhi;
    float advance=smoothstep(40.,max(350.,cellGround*.25),abs(rawPhi-phiInit));
    float ribbon=exp(-(rawPhi*rawPhi)/(edgeBand*edgeBand));
    return rawPhi+ribbon*dPhiBase*advance;
   }
   float homeSideWeight(sampler2D mask, vec2 uv, vec2 dx, vec2 dy, float fallback){
    ivec2 sz=textureSize(mask,0);
    vec2 fsz=vec2(sz);
    vec2 offA=0.45*dx+0.15*dy, offB=-0.15*dx+0.45*dy;
    float sum=0., cnt=0.;
    vec2 u0=uv+offA, u1=uv-offA, u2=uv+offB, u3=uv-offB;
    if(all(greaterThanEqual(u0,vec2(0.)))&&all(lessThanEqual(u0,vec2(1.)))){float a=texelFetch(mask,clamp(ivec2(u0*fsz),ivec2(0),sz-1),0).a;if(a>.1){sum+=step(.5,a);cnt+=1.;}}
    if(all(greaterThanEqual(u1,vec2(0.)))&&all(lessThanEqual(u1,vec2(1.)))){float a=texelFetch(mask,clamp(ivec2(u1*fsz),ivec2(0),sz-1),0).a;if(a>.1){sum+=step(.5,a);cnt+=1.;}}
    if(all(greaterThanEqual(u2,vec2(0.)))&&all(lessThanEqual(u2,vec2(1.)))){float a=texelFetch(mask,clamp(ivec2(u2*fsz),ivec2(0),sz-1),0).a;if(a>.1){sum+=step(.5,a);cnt+=1.;}}
    if(all(greaterThanEqual(u3,vec2(0.)))&&all(lessThanEqual(u3,vec2(1.)))){float a=texelFetch(mask,clamp(ivec2(u3*fsz),ivec2(0),sz-1),0).a;if(a>.1){sum+=step(.5,a);cnt+=1.;}}
    return cnt>0.?sum/cnt:fallback;
   }
   float aaStepPhi(float phi, float signDir){
    float fw=max(fwidth(phi),1e-4);
    return smoothstep(-0.75*fw,0.75*fw,phi*signDir);
   }
   void main(){
    vec2 rel=(gl_FragCoord.xy-resolution*.5)*pixel;
    GlobeHit g;
    float limbFade=1.0;
    if(uGlobeMode==1){
     g=globeIntersect(gl_FragCoord.xy,resolution);
     if(!g.hit)discard;
     rel=g.mercOffset;
     limbFade=smoothstep(0.02,0.16,g.ndv);
    }
    vec2 ground=rel+center;
    float worldWidth=GLOBE_R*GLOBE_TAU;
    if(uGlobeMode==1)ground.x-=round(ground.x/worldWidth)*worldWidth;
    vec2 maskPoint=ground-maskOffset;
    if(uGlobeMode==1)maskPoint.x-=round(maskPoint.x/worldWidth)*worldWidth;
    vec2 uv=maskPoint/span+.5;
    vec2 dx=dFdx(uv),dy=dFdy(uv);
    if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))discard;
    vec2 groundUV=ground/gridSpan*vec2(1.,-1.)+.5;
    bool outOfGrid=any(lessThan(groundUV,vec2(0.)))||any(greaterThan(groundUV,vec2(1.)));
    if(outOfGrid&&!useDomainMask)discard;
    float domain=useDomainMask?domainAt(uv):1.;
    if(domain<.005&&outOfGrid)discard;

    bool sideB=false;
    int baseIndex=0;
    vec3 rgb=vec3(0.);
    float front=0.;
    float fwNow=1.;
    float phiNowEdge=0.;
    float speed01=0.;
    float pushedMask=0.;
    float cellGround=max(cellMetres/max(metricScale,1e-4),1.);
    float absDistM=1e8;
    float aheadPhi=0.;
    float edgeSeed=0.;
    float pushSignOut=1.;
    float seaMask=0.;
    bool seaFrag=false;
    if(domain<.005){
     seaMask=hasSea?smoothstep(0.12,0.52,texture(seaField,groundUV).r):0.;
     if(seaMask>0.01){
      seaFrag=true;
      vec4 a0=sampleField(fieldA,groundUV);
      vec3 env0=sampleField(envField,groundUV).rgb;
      float invMetric=1./max(metricScale,1e-4);
      float edgeBand=cellGround*1.85;
      float dPhiBase=0.;
      if(abs(a0.r-env0.g)>40.){
       vec2 edgeParts=mapEdgeFractal(rel,pixel,cellMetres);
       float ridgeMask=smoothstep(.28,.78,env0.r);
       dPhiBase=(edgeParts.x*(1.-ridgeMask)+edgeParts.y*(1.-ridgeMask*.30))*invMetric;
      }
      phiNowEdge=fractalPhi(a0.r,env0.g,dPhiBase,edgeBand,cellGround);
      fwNow=max(fwidth(phiNowEdge),1e-4);
      float bWeight=smoothstep(-0.75*fwNow,0.75*fwNow,phiNowEdge);
      sideB=bWeight>=.5;
      baseIndex=sideB?3:0;
      float advR=max(0.,a0.g-a0.r),advB=max(0.,a0.r-a0.b);
      float leadAdv=max(advR,advB),counterAdv=min(advR,advB);
      float netAdv=max(0.,leadAdv-0.65*counterAdv);
      speed01=clamp(smoothstep(cellGround*0.25,cellGround*2.2,netAdv),0.,1.);
      pushedMask=uGlowStyle==0?0.:smoothstep(40.,220.,abs(a0.r-env0.g));
      float pushSign=advR>=advB?1.:-1.;
      pushSignOut=pushSign;
      aheadPhi=phiNowEdge*pushSign;
      absDistM=mix(abs(phiNowEdge),abs(a0.r),smoothstep(cellGround*0.75,cellGround*2.0,abs(a0.r)));
      float wave1=sin(ground.x*0.000045+ground.y*0.000037+simulationTime*2.1);
      float wave2=cos(ground.x*0.00011-ground.y*0.000089-simulationTime*1.6);
      edgeSeed=0.5+0.32*wave1+0.18*wave2;
      vec3 redSea=mix(colors[0],colors[1],0.45);
      vec3 blueSea=mix(colors[3],colors[4],0.45);
      rgb=mix(redSea,blueSea,bWeight);
      front=1.-smoothstep(.35,2.1,abs(phiNowEdge)/fwNow);
     }else{
      if(uGlowStyle==0)discard;
      float envA=texture(envField,groundUV).a;
      if(envA<.04)discard;
      vec4 a0=sampleField(fieldA,groundUV);
      vec3 env0=sampleField(envField,groundUV).rgb;
      float advR=max(0.,a0.g-a0.r),advB=max(0.,a0.r-a0.b);
      float leadAdv=max(advR,advB),counterAdv=min(advR,advB);
      float netAdv=max(0.,leadAdv-0.65*counterAdv);
      speed01=clamp(smoothstep(cellGround*0.28,cellGround*2.3,netAdv),0.,1.);
      pushedMask=smoothstep(40.,260.,abs(a0.r-env0.g));
      if(pushedMask<.005)discard;
      float fwRough=max(fwidth(a0.r),max(pixel*0.45,1.));
      float ambRadM=uGlowStyle==2?mix(min(8500.,fwRough*9.),min(25000.,fwRough*26.),speed01)
                  :uGlowStyle==5?mix(min(7500.,fwRough*8.),min(21000.,fwRough*21.),speed01)
                  :mix(min(6500.,fwRough*7.),min(18000.,fwRough*18.),speed01);
      float distM=abs(a0.r);
      float gFall=exp(-(distM*distM)/(ambRadM*ambRadM));
      float eFall=exp(-distM/(ambRadM*0.58));
      float ambStrength=pushedMask*smoothstep(0.04,0.75,envA)*mix(0.22,0.88,speed01)*(0.55*gFall+0.45*eFall);
      if(uGlowStyle==3)ambStrength*=0.62;
      else if(uGlowStyle==4)ambStrength*=0.72;
      else if(uGlowStyle==2)ambStrength*=1.25;
      float spillAlpha=clamp(ambStrength*0.30*opacity,0.,0.34);
      if(spillAlpha<.004)discard;
      vec3 slowCol=vec3(0.84,0.29,0.04);
      vec3 fastCol=uGlowStyle==2?vec3(1.0,0.62,0.14):vec3(1.0,0.74,0.22);
      vec3 spillRgb=mix(slowCol,fastCol,speed01);
      if(uGlobeMode==1){
       spillRgb=globeShadeOverlay(spillRgb,g,0.22);
       spillAlpha*=limbFade;
       if(uGlobeSolar==1)spillAlpha*=mix(0.80,1.0,globeSolarDayMask(g));
      }
      color=vec4(spillRgb,spillAlpha);
      return;
     }
    }
    ivec2 mCell=ivec2(0);
    if(useDomainMask){
     mCell=clamp(ivec2(uv*vec2(textureSize(domainMask,0))),ivec2(0),textureSize(domainMask,0)-1);
    }
    // An island narrower than a solver cell can still cover visible mask pixels.
    float homeSide=useDomainMask?texelFetch(domainMask,mCell,0).a:0.;
    if(seaFrag){
     // Maritime control zone and frontline computed above on !outOfGrid fragments.
    }else if(outOfGrid){
     // Alpha encodes a categorical home side. Keep edge antialiasing in the coverage channel.
     if(homeSide<.1)discard;
     sideB=homeSide>=.5;
     baseIndex=sideB?3:0;
     rgb=colors[baseIndex];
    }else{
     vec4 a0=sampleField(fieldA,groundUV);
     vec2 unb0=sampleField(fieldB,groundUV).rg;
     vec3 env0=sampleField(envField,groundUV).rgb;
     float invMetric=1./max(metricScale,1e-4);
     float cellGround=max(cellMetres*invMetric,1.);
     float edgeBand=cellGround*1.85;

     float maxDelta=max(abs(a0.r-env0.g),max(abs(a0.g-env0.g),max(abs(a0.b-env0.g),max(abs(unb0.r-env0.g),abs(unb0.g-env0.g)))));
     float dPhiBase=0.;
     if(maxDelta>40.){
      vec2 edgeParts=mapEdgeFractal(rel,pixel,cellMetres);
      float ridgeMask=smoothstep(.28,.78,env0.r);
      float macroBarrier=clamp(max(ridgeMask,env0.b),0.,1.);
      float fineBarrier=clamp(max(ridgeMask*.30,env0.b*.75),0.,1.);
      dPhiBase=(edgeParts.x*(1.-macroBarrier)+edgeParts.y*(1.-fineBarrier))*invMetric;
     }

     bool snapToBorder=useDomainMask&&homeSide>.1;
     bool homeB=homeSide>=.5;
     bool unpushedNow=snapToBorder&&abs(a0.r-env0.g)<=40.&&((a0.r>=0.)==homeB);
     float homeW=snapToBorder?homeSideWeight(domainMask,uv,dx,dy,homeB?1.:0.):(homeB?1.:0.);
     phiNowEdge=fractalPhi(a0.r,env0.g,dPhiBase,edgeBand,cellGround);
     fwNow=max(fwidth(phiNowEdge),1e-4);
     float bWeight=unpushedNow?homeW:smoothstep(-0.75*fwNow,0.75*fwNow,phiNowEdge);
     sideB=bWeight>=.5;

     float stabEdgeR=fractalPhi(a0.g,env0.g,dPhiBase,edgeBand,cellGround);
     float stabEdgeB=fractalPhi(a0.b,env0.g,dPhiBase,edgeBand,cellGround);
     float tier2W_R=(snapToBorder&&abs(a0.g-env0.g)<=40.)?(1.-homeW):aaStepPhi(stabEdgeR,-1.);
     float tier2W_B=(snapToBorder&&abs(a0.b-env0.g)<=40.)?homeW:aaStepPhi(stabEdgeB,1.);

     float unbEdgeR=fractalPhi(unb0.r,env0.g,dPhiBase,edgeBand,cellGround);
     float unbEdgeB=fractalPhi(unb0.g,env0.g,dPhiBase,edgeBand,cellGround);
     float unbW_R=(snapToBorder&&abs(unb0.r-env0.g)<=40.)?(1.-homeW):aaStepPhi(unbEdgeR,-1.);
     float unbW_B=(snapToBorder&&abs(unb0.g-env0.g)<=40.)?homeW:aaStepPhi(unbEdgeB,1.);

     float nativeRW=snapToBorder?(1.-homeW):(env0.g<0.?1.:0.);
     float nativeBW=snapToBorder?homeW:(env0.g>=0.?1.:0.);
     float t3W_R=nativeRW*unbW_R;
     float t3W_B=nativeBW*unbW_B;
     if(useDomainMask&&hasControl){
      vec4 control=texture(controlTexture,groundUV);
      if(control.r!=0.){
       nativeRW=control.r<0.?1.:0.;
       float mode=abs(control.r);
       float fade=mode==3.?1.:mode>=4.?smoothstep(0.,${TIER3_FADE_SECONDS.toFixed(1)},simulationTime-control.b):0.;
       float held=(mode==2.||mode==3.||mode==6.)?unbW_R:0.;
       t3W_R=max(fade,held);
      }
      if(control.g!=0.){
       nativeBW=control.g<0.?1.:0.;
       float mode=abs(control.g);
       float fade=mode==3.?1.:mode>=4.?smoothstep(0.,${TIER3_FADE_SECONDS.toFixed(1)},simulationTime-control.a):0.;
       float held=(mode==2.||mode==3.||mode==6.)?unbW_B:0.;
       t3W_B=max(fade,held);
      }
     }

     // Keep hatching aligned to projected metres regardless of fractal edge curvature.
     float distance=(ground.x+ground.y)*.7071067812;
     float footprint=max(fwidth(distance),.001);
     float centered=mod(distance,stripePeriod)-.5*(stripePeriod-stripeWidth);
     float stripe=(hatchIntegral(centered+.5*footprint,stripePeriod,stripeWidth)
                  -hatchIntegral(centered-.5*footprint,stripePeriod,stripeWidth))/footprint;

     baseIndex=sideB?3:0;
     vec3 colR1=colors[2]*(1.-.24*stripe), colR2=colors[1], colR3=mix(mix(colors[0],colors[2],stripe),colors[0],nativeRW);
     vec3 colB1=colors[5]*(1.-.24*stripe), colB2=colors[4], colB3=mix(mix(colors[3],colors[5],stripe),colors[3],nativeBW);
     vec3 rgbR=mix(mix(colR1,colR2,tier2W_R),colR3,t3W_R);
     vec3 rgbB=mix(mix(colB1,colB2,tier2W_B),colB3,t3W_B);
     rgb=mix(rgbR,rgbB,bWeight);
     front=unpushedNow?0.:(1.-smoothstep(.35,2.1,abs(phiNowEdge)/fwNow));
     if(uGlowStyle>0){
      float advR=max(0.,a0.g-a0.r),advB=max(0.,a0.r-a0.b);
      float leadAdv=max(advR,advB),counterAdv=min(advR,advB);
      float netAdv=max(0.,leadAdv-0.65*counterAdv);
      speed01=clamp(smoothstep(cellGround*0.25,cellGround*2.2,netAdv),0.,1.);
      pushedMask=unpushedNow?0.:smoothstep(40.,220.,abs(a0.r-env0.g));
      float pushSign=advR>=advB?1.:-1.;
      pushSignOut=pushSign;
      aheadPhi=phiNowEdge*pushSign;
      absDistM=mix(abs(phiNowEdge),abs(a0.r),smoothstep(cellGround*0.75,cellGround*2.0,abs(a0.r)));
      float wave1=sin(ground.x*0.000045+ground.y*0.000037+simulationTime*2.1);
      float wave2=cos(ground.x*0.00011-ground.y*0.000089-simulationTime*1.6);
      edgeSeed=0.5+0.32*wave1+0.18*wave2;
     }
    }

    if(!seaFrag&&useDomainMask&&hasHighlight&&!outOfGrid){
     vec2 starts=texture(highlightTexture,groundUV).rg;
     float start=(sideB?starts.g:starts.r)-1.;
     float u=(simulationTime-start)/${PROVINCE_FLASH_SECONDS.toFixed(1)};
     if(start>=0.&&u>.001&&u<.999){
      rgb=mix(rgb,mix(colors[baseIndex+2],vec3(1.),.65),sin(3.14159265*u)*.78);
     }
    }

    float alpha=seaFrag?(seaMask*clamp(opacity,0.25,1.)*mix(0.20,0.32,pushedMask)):(opacity*domain);
    if(seaFrag){
     float calmWeight=1.-pushedMask;
     if(calmWeight>0.01){
      float pxDistSea=abs(phiNowEdge)/fwNow;
      float seaInk=calmWeight*(1.-smoothstep(1.3,2.5,pxDistSea));
      float seaCore=calmWeight*(1.-smoothstep(0.35,1.15,pxDistSea));
      rgb=mix(rgb,vec3(0.06,0.10,0.14),seaInk*0.78);
      rgb=mix(rgb,vec3(0.96,0.78,0.34),seaCore*0.92);
      alpha=max(alpha,seaMask*max(seaInk*0.62,seaCore*0.92));
     }
    }
    if(uGlowStyle==0){
     if(!seaFrag)rgb=mix(rgb,vec3(.08,.14,.13),front*.42);
    }else if(pushedMask>.001&&!outOfGrid){
     float pxDist=abs(phiNowEdge)/fwNow;
     float pxAhead=aheadPhi/fwNow;
     float spEase=speed01*speed01*(3.-2.*speed01);
     vec3 darkEmber=vec3(0.76,0.25,0.03);
     vec3 warmOrange=vec3(0.95,0.42,0.07);
     vec3 brightGold=vec3(1.00,0.74,0.22);
     vec3 whiteHot=vec3(1.00,0.96,0.78);
     float coreMask=0.;
     float outerHalo=0.;
     float ambGlow=0.;
     vec3 coreCol=warmOrange;
     vec3 ambCol=darkEmber;
     float inkCasing=0.;

     if(uGlowStyle==1){
      // Style 1: Molten Gold Filament - crisp tight glowing edge + balanced warm gold ambient light
      float wCore=mix(0.95,2.45,spEase);
      float wHalo=mix(2.20,5.40,spEase);
      coreMask=pushedMask*(1.-smoothstep(wCore*0.30,wCore,pxDist));
      outerHalo=pushedMask*exp(-(pxDist*pxDist)/(wHalo*wHalo))*mix(0.26,0.92,spEase);
      float ambRad=mix(min(3800.,fwNow*6.0),min(13000.,fwNow*18.0),spEase);
      ambGlow=pushedMask*(0.55*exp(-(absDistM*absDistM)/(ambRad*ambRad))+0.45*exp(-absDistM/(ambRad*0.55)))*mix(0.14,0.62,spEase);
      coreCol=mix(vec3(0.84,0.26,0.02),vec3(1.00,0.95,0.74),smoothstep(0.22,0.92,spEase));
      coreCol=mix(coreCol,vec3(1.00,0.66,0.12),smoothstep(0.0,wCore*0.90,pxDist)*(1.-spEase*0.38));
      ambCol=mix(vec3(0.78,0.24,0.02),vec3(1.00,0.62,0.12),spEase);
     }else if(uGlowStyle==2){
      // Style 2: Deep Ember Atmospheric - slim filament + dramatic wide orange-gold ambient illumination
      float wCore=mix(0.78,1.78,spEase);
      float wHalo=mix(3.60,11.0,spEase);
      coreMask=pushedMask*(1.-smoothstep(wCore*0.25,wCore,pxDist));
      outerHalo=pushedMask*exp(-(pxDist*pxDist)/(wHalo*wHalo))*mix(0.32,1.05,spEase);
      float ambRad=mix(min(6500.,fwNow*11.0),min(24000.,fwNow*40.0),spEase);
      ambGlow=pushedMask*(0.46*exp(-(absDistM*absDistM)/(ambRad*ambRad))+0.54*exp(-absDistM/(ambRad*0.70)))*mix(0.28,1.25,spEase);
      coreCol=mix(vec3(0.74,0.20,0.02),vec3(1.00,0.88,0.48),smoothstep(0.22,0.94,spEase));
      ambCol=mix(vec3(0.76,0.19,0.01),vec3(1.00,0.42,0.04),spEase);
     }else if(uGlowStyle==3){
      // Style 3: Cartographic Ink-Cased Gilt - prominent dark charcoal trench + backlit champagne-gold filament
      float wCore=mix(0.95,2.25,spEase);
      float wInk=wCore+1.85;
      coreMask=pushedMask*(1.-smoothstep(wCore*0.34,wCore,pxDist));
      inkCasing=pushedMask*smoothstep(wCore*0.42,wCore*0.95,pxDist)*(1.-smoothstep(wInk,wInk+1.35,pxDist))*mix(0.88,0.78,spEase);
      outerHalo=pushedMask*exp(-(pxDist*pxDist)/(mix(2.2,4.8,spEase)*mix(2.2,4.8,spEase)))*mix(0.14,0.55,spEase);
      float ambRad=mix(min(3000.,fwNow*4.5),min(10000.,fwNow*13.0),spEase);
      ambGlow=pushedMask*exp(-(absDistM*absDistM)/(ambRad*ambRad))*mix(0.08,0.38,spEase);
      coreCol=mix(vec3(0.86,0.32,0.03),vec3(1.00,0.98,0.86),smoothstep(0.18,0.84,spEase));
      ambCol=mix(vec3(0.82,0.28,0.03),vec3(1.00,0.74,0.20),spEase);
     }else if(uGlowStyle==4){
      // Style 4: Spectral Faction-Harmonic Arc - slow dim orange -> fast white-gold core + faction-tinted ambient radiance
      float wCore=mix(0.90,2.35,spEase);
      float wHalo=mix(2.60,7.40,spEase);
      coreMask=pushedMask*(1.-smoothstep(wCore*0.28,wCore,pxDist));
      outerHalo=pushedMask*exp(-(pxDist*pxDist)/(wHalo*wHalo))*mix(0.24,0.96,spEase);
      float ambRad=mix(min(4500.,fwNow*7.0),min(18000.,fwNow*25.0),spEase);
      ambGlow=pushedMask*(0.52*exp(-(absDistM*absDistM)/(ambRad*ambRad))+0.48*exp(-absDistM/(ambRad*0.60)))*mix(0.16,0.86,spEase);
      vec3 fastCore=pushSignOut>0.?vec3(1.00,0.90,0.58):vec3(0.78,0.96,1.00);
      vec3 fastAmb=pushSignOut>0.?vec3(1.00,0.28,0.06):vec3(0.18,0.72,1.00);
      coreCol=mix(vec3(0.76,0.23,0.02),fastCore,smoothstep(0.20,0.90,spEase));
      ambCol=mix(vec3(0.74,0.22,0.02),fastAmb,smoothstep(0.12,0.85,spEase));
     }else{
      // Style 5: Directional Shockwave & Thermal Wake - sharp leading bow + trailing pulsing orange-gold wake
      float node=mix(1.0,0.62+0.72*edgeSeed,spEase);
      float wCore=mix(0.90,2.25,spEase)*mix(1.0,0.82+0.36*edgeSeed,spEase);
      coreMask=pushedMask*(1.-smoothstep(wCore*0.28,wCore,pxDist));
      float behindMask=smoothstep(0.6,-3.8,pxAhead);
      float wWake=mix(2.0,12.5,spEase)*mix(0.26,1.65,behindMask);
      outerHalo=pushedMask*exp(-(pxDist*pxDist)/(wWake*wWake))*mix(0.22,1.02,spEase)*mix(1.0,node,behindMask);
      float ambRadBehind=mix(min(4800.,fwNow*7.5),min(22000.,fwNow*30.0),spEase);
      float ambRadAhead=mix(min(1800.,fwNow*2.5),min(4200.,fwNow*5.5),spEase);
      float dirRad=mix(ambRadAhead,ambRadBehind,behindMask);
      ambGlow=pushedMask*exp(-(absDistM*absDistM)/(dirRad*dirRad))*mix(0.14,0.95,spEase)*mix(0.18,1.35,behindMask)*mix(1.0,0.78+0.44*edgeSeed,spEase);
      coreCol=mix(vec3(0.78,0.24,0.02),mix(brightGold,whiteHot,clamp(spEase*node,0.,1.)),smoothstep(0.16,0.86,spEase));
      ambCol=mix(vec3(0.78,0.23,0.02),mix(vec3(1.00,0.44,0.04),vec3(1.00,0.74,0.18),1.-behindMask*0.60),spEase);
     }

     if(inkCasing>.001){
      rgb=mix(rgb,vec3(0.06,0.05,0.05),inkCasing);
     }
     float radStr=clamp(ambGlow+outerHalo*0.42,0.,1.);
     vec3 warmAtten=uGlowStyle==4&&pushSignOut<=0.
      ? mix(vec3(1.0),vec3(0.72,0.90,1.02),clamp(ambGlow*0.75,0.,1.))
      : mix(vec3(1.0),vec3(0.92,0.76,0.36),clamp(ambGlow*1.10,0.,1.));
     rgb=clamp(rgb*warmAtten+ambCol*(radStr*0.86),0.,1.);
     rgb=clamp(rgb+mix(ambCol,coreCol,0.45)*(outerHalo*0.44*mix(0.28,1.0,spEase)),0.,1.);
     float coreBlend=coreMask*mix(0.62,1.0,spEase);
     rgb=mix(rgb,coreCol,coreBlend);
     alpha=mix(alpha,max(alpha,mix(0.88,0.98,spEase)),clamp(coreMask*0.92+outerHalo*0.25,0.,1.));
     if(seaFrag)alpha*=seaMask;
    }
    if(!seaFrag&&useDomainMask&&drawDomainOutline){
     float innerRim=min(min(domainAt(uv+2.2*dx),domainAt(uv-2.2*dx)),
                        min(domainAt(uv+2.2*dy),domainAt(uv-2.2*dy)));
     float wideRim=min(min(domainAt(uv+6.5*dx),domainAt(uv-6.5*dx)),
                       min(domainAt(uv+6.5*dy),domainAt(uv-6.5*dy)));
     float coreEdge=smoothstep(.04,.85,1.-innerRim);
     float gradEdge=smoothstep(.02,.92,1.-wideRim);
     vec3 rimTint=clamp(colors[baseIndex]*0.54,vec3(0.06),vec3(0.75));
     rgb=mix(rgb,rimTint,gradEdge*0.42);
     rgb=mix(rgb,rimTint*0.68,coreEdge*0.62);
     alpha*=mix(1.,min(.94,opacity*1.32)/max(opacity,.001),max(coreEdge,gradEdge*.55));
    }
    if(uGlobeMode==1){
     rgb=globeShadeOverlay(rgb,g,0.30);
     alpha*=limbFade;
     if(uGlobeSolar==1)alpha*=mix(0.80,1.0,globeSolarDayMask(g));
    }
    color=vec4(rgb,alpha);
   }`));
  gl.linkProgram(surface);
  if(!gl.getProgramParameter(surface,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(surface)||'front surface link');
  this.surfaceUniforms=Object.fromEntries([
   'fieldA','fieldB','envField','domainMask','controlTexture','highlightTexture','seaField','simulationTime',
   'useDomainMask','hasControl','hasHighlight','drawDomainOutline','hasSea','uGlowStyle',
   'resolution','center','maskOffset','span','gridSpan','pixel','opacity','colors',
   'stripePeriod','stripeWidth','cellMetres','metricScale',
  ].map(name=>[name,gl.getUniformLocation(surface,name)]));
 }

 initDomain(scene:Scene){
  const geom=scene.political?.domain;
  if(!geom){this.domainRings=[];this.domainExceedsGrid=false;return;}
  const b=scene.bounds;
  const cx=(b[0]+b[2])*0.5,cy=(b[1]+b[3])*0.5;
  this.domainOrigin=[cx,cy];
  let qx0=b[0]-cx,qy0=b[1]-cy,qx1=b[2]-cx,qy1=b[3]-cy;
  const units:{mercRings:Point[][];homeSide:number}[]=[];
  const pushPolys=(polygons:Point[][][],sideAlpha:number)=>{
   for(const poly of polygons){
    const rings=poly.filter(ring=>ring.length>=3);
    if(!rings.length)continue;
    for(const ring of rings)for(const [x,y] of ring){
     const dx=x-cx,dy=y-cy;
     qx0=Math.min(qx0,dx);qx1=Math.max(qx1,dx);
     qy0=Math.min(qy0,dy);qy1=Math.max(qy1,dy);
    }
    units.push({mercRings:rings,homeSide:sideAlpha});
   }
  };
  const countries=scene.political?.countries;
  const factions=scene.factions;
  if(countries&&factions){
   for(const id of factions.red||[]){
    const coords=countries[id]?.coordinates;
    if(coords?.length)pushPolys(coords,0.25);
   }
   for(const id of factions.blue||[]){
    const coords=countries[id]?.coordinates;
    if(coords?.length)pushPolys(coords,0.75);
   }
  }
  if(!units.length){
   const polygons=geom.type==='Polygon'?[geom.coordinates]:geom.coordinates;
   pushPolys(polygons,0);
  }
  this.domainFullBounds=[cx+qx0,cy+qy0,cx+qx1,cy+qy1];
  this.domainExceedsGrid=(qx1-qx0)>(b[2]-b[0])*1.05||(qy1-qy0)>(b[3]-b[1])*1.05;
  const mask=packDomainMask(b,units);
  const gl=this.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER,this.domainVbo);
  gl.bufferData(gl.ARRAY_BUFFER,mask.vertices,gl.STATIC_DRAW);
  this.domainRings=mask.groups;
  this.lastMaskKey='';
  this.bakedMaskOrigin=null;
  this.bakedInteractiveLowRes=false;
 }

 ensureMaskFbo(w:number,h:number){
  if(this.maskW===w&&this.maskH===h)return;
  const gl=this.gl;
  gl.bindTexture(gl.TEXTURE_2D,this.maskTex);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.maskFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.maskTex,0);
  resizeMaskStencil(gl,this.maskRb,[this.maskFbo],w,h);
  this.maskW=w;this.maskH=h;
 }

 initModel(model:GridModel){
  this.width=model.width;this.height=model.height;this.metric=model.metric||1;
  this.paintSize=controlPaintSize(this.width,this.height);
  this.hasPaint=[false,false];
  this.lastPaint=undefined;
  const n=this.width*this.height;
  const env=new Float32Array(n*4),b=model.bounds;
  const sx=(b[2]-b[0])/Math.max(1,this.width-1),sy=(b[3]-b[1])/Math.max(1,this.height-1);
  const cellMetres=Math.min(sx,sy),cityR=Math.min(Math.max(cellMetres*.45,3500),6000),invCityR2=1/(cityR*cityR);
  for(let i=0,k=0;i<n;i++,k+=4){
   env[k]=model.evidence?.[i]??0;
   env[k+1]=model.phi?.[i]??0;
   const nearest=model.nearest?.[i]??i;
   env[k+3]=nearest>=0&&Math.abs(nearest%this.width-i%this.width)<=1&&
    Math.abs(Math.floor(nearest/this.width)-Math.floor(i/this.width))<=1?1:0;
  }
  if(model.cities?.length){
   const rx=Math.ceil(cityR*2.2/Math.max(1,sx)),ry=Math.ceil(cityR*2.2/Math.max(1,sy));
   for(const c of model.cities){
    const cx=(c.x-b[0])/sx,cy=(b[3]-c.y)/sy;
    const x0=Math.max(0,Math.floor(cx-rx)),x1=Math.min(this.width-1,Math.ceil(cx+rx));
    const y0=Math.max(0,Math.floor(cy-ry)),y1=Math.min(this.height-1,Math.ceil(cy+ry));
    for(let gy=y0;gy<=y1;gy++){
     const wy=b[3]-gy*sy,dy=wy-c.y;
     for(let gx=x0;gx<=x1;gx++){
      const wx=b[0]+gx*sx,dx=wx-c.x,d2=dx*dx+dy*dy;
      if(d2>cityR*cityR*4.84)continue;
      const w=Math.exp(-0.5*d2*invCityR2),idx=(gy*this.width+gx)*4+2;
      if(w>env[idx])env[idx]=w;
     }
    }
   }
  }
  const gl=this.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER,this.fieldInput);
  gl.bufferData(gl.ARRAY_BUFFER,n*20,gl.STREAM_DRAW);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK,this.fieldFeedback);
  for(const [i,channels] of [4,2].entries()){
   gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER,this.fieldOutput[i]);
   gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER,n*channels*4,gl.STREAM_COPY);
   gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,i,this.fieldOutput[i]);
  }
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK,null);
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER,null);
  gl.bindTexture(gl.TEXTURE_2D,this.texA);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,this.width,this.height,0,gl.RGBA,gl.FLOAT,null);
  gl.bindTexture(gl.TEXTURE_2D,this.texB);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RG32F,this.width,this.height,0,gl.RG,gl.FLOAT,null);
  gl.bindTexture(gl.TEXTURE_2D,this.texEnv);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,this.width,this.height,0,gl.RGBA,gl.FLOAT,env);
  const seaArr=model.sea;
  this.hasSea=Boolean(seaArr&&seaArr.length===n&&seaArr.some(Boolean));
  gl.bindTexture(gl.TEXTURE_2D,this.texSea);
  if(this.hasSea&&seaArr){
   const seaBytes=new Uint8Array(n);
   for(let i=0;i<n;i++)seaBytes[i]=seaArr[i]?255:0;
   gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
   gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,this.width,this.height,0,gl.RED,gl.UNSIGNED_BYTE,seaBytes);
   gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
  }else{
   gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,1,1,0,gl.RED,gl.UNSIGNED_BYTE,new Uint8Array([0]));
  }
  this.fieldUploaded=false;
  this.uploadGuidance(model.guidance);
 }

 uploadGuidance(guidance?:FractalModel['guidance']){
  const id=guidance?.identity||'none';
  if(id===this.guidanceId)return;
  this.guidanceId=id;
  const gl=this.gl;
  gl.bindTexture(gl.TEXTURE_2D,this.texGuide);
  if(!guidance||!guidance.angles?.length){
   this.hasGuidance=false;
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RG32F,1,1,0,gl.RG,gl.FLOAT,new Float32Array([0,1]));
   return;
  }
  this.hasGuidance=true;
  this.guideBounds=guidance.bounds as [number,number,number,number];
  this.guideSize=[guidance.width,guidance.height];
  this.guideSpacing=guidance.spacing;
  const n=guidance.width*guidance.height,data=new Float32Array(n*2);
  for(let i=0;i<n;i++){data[i*2]=guidance.angles[i]||0;data[i*2+1]=guidance.gains?guidance.gains[i]:1;}
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RG32F,guidance.width,guidance.height,0,gl.RG,gl.FLOAT,data);
 }

 uploadField(packed:Float32Array,paint?:Float32Array,highlightAt=0,revision?:number,time=0){
  this.simulationTime=time;
  if(!this.width||!this.height)return;
  const gl=this.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER,this.fieldInput);
  gl.bufferSubData(gl.ARRAY_BUFFER,0,packed);
  gl.useProgram(this.fieldProgram);
  gl.bindVertexArray(this.fieldVao);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK,this.fieldFeedback);
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.beginTransformFeedback(gl.POINTS);
  gl.drawArrays(gl.POINTS,0,this.width*this.height);
  gl.endTransformFeedback();
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK,null);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,this.fieldOutput[0]);
  gl.bindTexture(gl.TEXTURE_2D,this.texA);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,this.width,this.height,gl.RGBA,gl.FLOAT,0);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,this.fieldOutput[1]);
  gl.bindTexture(gl.TEXTURE_2D,this.texB);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,this.width,this.height,gl.RG,gl.FLOAT,0);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);
  this.fieldUploaded=true;

  this.uploadPaint(paint,highlightAt,revision);
 }

 private uploadPaint(paint:Float32Array|undefined,highlightAt:number,revision?:number) {
  if(this.lastPaintRevision===revision&&this.lastHighlightAt===highlightAt&&this.lastPaint?.length===paint?.length&&
     (!paint||paint.every((value,i)=>value===this.lastPaint![i])))return;
  this.lastPaint=paint;
  this.lastPaintRevision=revision;
  this.lastHighlightAt=highlightAt;
  const count=(paint?.length??0)/CONTROL_PAINT_STRIDE;
  this.hasPaint=[highlightAt>0,count>highlightAt];
  if(!paint?.length)return;

  const gl=this.gl,[w,h]=this.paintSize;
  const key=w+':'+h,stride=CONTROL_PAINT_STRIDE*4;
  const previous=gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer|null;
  if(this.floatPaint){
   gl.useProgram(this.paintProgram);
   gl.uniform2f(this.paintSizeUniform,w,h);
   gl.bindVertexArray(this.paintVao);
   gl.bindBuffer(gl.ARRAY_BUFFER,this.paintBuffer);
   gl.bufferData(gl.ARRAY_BUFFER,paint,gl.STREAM_DRAW);
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.paintFbo);
   gl.viewport(0,0,w,h);
   gl.disable(gl.BLEND);
   gl.clearColor(0,0,0,0);
  }
  for(const layer of [0,1] as const){
   if(!this.hasPaint[layer])continue;
   const begin=layer===0?0:highlightAt,end=layer===0?highlightAt:count;
   const texture=this.paintTextures[layer];
   const channels=layer===0?4:2,format=layer===0?gl.RGBA:gl.RG,storage=layer===0?gl.RGBA32F:gl.RG32F;
   gl.bindTexture(gl.TEXTURE_2D,texture);
   if(this.allocatedPaintSize[layer]!==key){
    gl.texImage2D(gl.TEXTURE_2D,0,storage,w,h,0,format,gl.FLOAT,null);
    this.allocatedPaintSize[layer]=key;
   }
   if(this.floatPaint){
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,stride,begin*stride);gl.vertexAttribDivisor(0,1);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,4,gl.FLOAT,false,stride,begin*stride+12);gl.vertexAttribDivisor(1,1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,end-begin);
   }else{
    const pixels=new Float32Array(w*h*channels);
    for(let run=begin;run<end;run++){
     const i=run*CONTROL_PAINT_STRIDE,row=paint[i+2]*w;
     for(let x=paint[i];x<paint[i+1];x++){
      const pixel=(row+x)*channels;
      for(let c=0;c<channels;c++)pixels[pixel+c]=paint[i+3+c];
     }
    }
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,w,h,format,gl.FLOAT,pixels);
   }
  }
  if(this.floatPaint){
   gl.bindVertexArray(null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
  }
 }

 render(camera:Camera,wCss:number,hCss:number,dpr:number,scene:Scene,fractalModel:FractalModel,fractalOn:boolean,strength:number,intensity:number,sourceStrength:number,useDomainMask:boolean,gFrame:GlobeFrame|null=null,regionState?:MapState){
  if(!this.fieldUploaded)return;
  const gl=this.gl;
  const [x0,y0,x1,y1]=scene.bounds;
  const pitch=Math.max((x1-x0)/Math.max(2,this.width*2),(y1-y0)/Math.max(2,this.height*2),
   Math.max(x1-x0,y1-y0)/Math.min(2044,this.maxTextureSize-4));
  const bw=Math.ceil((x1-x0)/pitch)+4,bh=Math.ceil((y1-y0)/pitch)+4;
  const origin={x:(x0+x1)*.5,y:(y0+y1)*.5,scale:pitch};
  const ref=gFrame?{x:gFrame.camMercX,y:gFrame.camMercY,scale:gFrame.scale}:camera;
  const masked=useDomainMask&&this.domainRings.length>0;
  const interacting=!!regionState?.regionInteracting&&!regionState?.exportMode;
  let maskOrigin=origin,maskWidth=bw,maskHeight=bh;
  const localPitch=ref.scale/dpr;
  const useLocalMask=masked&&regionState?.combatVisible&&(localPitch<pitch||this.domainExceedsGrid);
  if(useLocalMask){
   const globeView=gFrame&&regionState.globe?.visibleEuropeBox(gFrame,this.domainExceedsGrid?this.domainFullBounds:scene.bounds);
   const pad=ref.scale*8;
   const crossesSeam=globeView&&globeView.sx>MERCATOR_WORLD_WIDTH/2&&
    Math.abs(ref.x)>MERCATOR_WORLD_WIDTH/4&&wCss*ref.scale<MERCATOR_WORLD_WIDTH/4;
   const viewWidth=crossesSeam?globeView.sy*wCss/hCss:globeView?.sx??0;
   const spanX=Math.max(wCss*ref.scale,viewWidth)+2*pad;
   const spanY=Math.max(hCss*ref.scale,globeView?.sy??0)+2*pad;
   const maxMaskDim=interacting?2048:4096;
   const targetDiv=interacting?1920:3840;
   const spacing=2**Math.max(Math.floor(Math.log2(localPitch)),Math.ceil(Math.log2(Math.max(spanX,spanY)/targetDiv)));
   const step=spacing*128;
   const x=crossesSeam?ref.x:globeView?.cx??ref.x,y=globeView?.cy??ref.y;
   maskOrigin={x:Math.round(x/step)*step,y:Math.round(y/step)*step,scale:spacing};
   const worldWidth=2*Math.PI*EARTH_R;
   if(gFrame)maskOrigin.x-=Math.round((maskOrigin.x-origin.x)/worldWidth)*worldWidth;
   maskWidth=Math.min(maxMaskDim,Math.ceil(spanX/step+1)*128);
   maskHeight=Math.min(maxMaskDim,Math.ceil(spanY/step+1)*128);
  }
  if(masked){
   const domainKey=`${this.domainOrigin[0]}:${this.domainOrigin[1]}`;
   let reusedDuringDrag=false;
   if(interacting&&this.lastMaskKey&&this.bakedMaskOrigin&&this.bakedDomainOriginKey===domainKey){
    const bHalfX=this.bakedMaskW*this.bakedMaskOrigin.scale*0.5;
    const bHalfY=this.bakedMaskH*this.bakedMaskOrigin.scale*0.5;
    const rHalfX=maskWidth*maskOrigin.scale*0.5;
    const rHalfY=maskHeight*maskOrigin.scale*0.5;
    const inside=
     maskOrigin.x-rHalfX>=this.bakedMaskOrigin.x-bHalfX&&
     maskOrigin.x+rHalfX<=this.bakedMaskOrigin.x+bHalfX&&
     maskOrigin.y-rHalfY>=this.bakedMaskOrigin.y-bHalfY&&
     maskOrigin.y+rHalfY<=this.bakedMaskOrigin.y+bHalfY;
    const ratioOk=this.bakedMaskOrigin.scale<=maskOrigin.scale*3.0&&maskOrigin.scale<=this.bakedMaskOrigin.scale*3.0;
    if(inside&&ratioOk){
     maskOrigin=this.bakedMaskOrigin;
     maskWidth=this.bakedMaskW;
     maskHeight=this.bakedMaskH;
     reusedDuringDrag=true;
    }
   }
   if(!reusedDuringDrag){
    if(interacting&&useLocalMask){
     // Reserve space in world coordinates for the next few camera positions.
     // Stable allocation sizes also avoid reallocating both stencil targets on each wheel event.
     maskWidth=Math.min(2048,Math.ceil((maskWidth+128)/512)*512);
     maskHeight=Math.min(2048,Math.ceil((maskHeight+128)/512)*512);
    }
    this.bakeDomain(maskOrigin,maskWidth,maskHeight,interacting,!!gFrame);
   }
  }
  const w=Math.max(2,Math.round(wCss*dpr)),h=Math.max(2,Math.round(hCss*dpr));
  if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h;}
  const u=this.surfaceUniforms;
  gl.viewport(0,0,w,h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(this.surfaceProgram);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.texA);
  gl.uniform1i(u.fieldA,0);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.texB);
  gl.uniform1i(u.fieldB,1);
  gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,this.texEnv);
  gl.uniform1i(u.envField,2);
  gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,this.maskTex);
  gl.uniform1i(u.domainMask,3);
  gl.activeTexture(gl.TEXTURE4);gl.bindTexture(gl.TEXTURE_2D,this.paintTextures[0]);
  gl.uniform1i(u.controlTexture,4);
  gl.activeTexture(gl.TEXTURE5);gl.bindTexture(gl.TEXTURE_2D,this.paintTextures[1]);
  gl.uniform1i(u.highlightTexture,5);
  gl.activeTexture(gl.TEXTURE6);gl.bindTexture(gl.TEXTURE_2D,this.texSea);
  gl.uniform1i(u.seaField,6);
  gl.uniform1f(u.simulationTime,this.simulationTime);
  gl.uniform1i(u.useDomainMask,masked?1:0);
  gl.uniform1i(u.hasControl,this.hasPaint[0]?1:0);
  gl.uniform1i(u.hasHighlight,this.hasPaint[1]?1:0);
  gl.uniform1i(u.hasSea,this.hasSea?1:0);
  gl.uniform1i(u.drawDomainOutline,scene.political.administrativeDomain||!regionState?.combatVisible?1:0);
  const rawGlow=(regionState as any)?.glowStyle??(regionState as any)?.frontGlowStyle??(globalThis as any).__nomosGlowStyle??new URLSearchParams(typeof location!=='undefined'?location.search:'').get('glowStyle');
  const parsedGlow=rawGlow!==null&&rawGlow!==undefined&&rawGlow!==''?Number(rawGlow):NaN;
  const glowStyle=Number.isInteger(parsedGlow)?Math.max(0,Math.min(5,parsedGlow)):3;
  gl.uniform1i(u.uGlowStyle,glowStyle);
  gl.uniform1f(u.opacity,scene.controlStyle.opacity);
  gl.uniform2f(u.resolution,w,h);
  gl.uniform1f(u.pixel,ref.scale*wCss/w);
  gl.uniform2f(u.center,ref.x-origin.x,ref.y-origin.y);
  gl.uniform2f(u.maskOffset,maskOrigin.x-origin.x,maskOrigin.y-origin.y);
  gl.uniform2f(u.span,maskWidth*maskOrigin.scale,maskHeight*maskOrigin.scale);
  gl.uniform2f(u.gridSpan,x1-x0,y1-y0);
  gl.uniform1f(u.cellMetres,Math.min((x1-x0)/Math.max(1,this.width-1),(y1-y0)/Math.max(1,this.height-1)));
  gl.uniform1f(u.metricScale,this.metric||1);
  gl.uniform1f(u.stripePeriod,pitch*6/Math.SQRT2);
  gl.uniform1f(u.stripeWidth,pitch*1.56/Math.SQRT2);
  const cols=(regionState as any)?.controlColorsOverride??scene.controlStyle.colors.slice(1,7);
  for(let i=0;i<6;i++){
   const c=cols[i];
   this.flatCols.set([c[0]/255,c[1]/255,c[2]/255],i*3);
  }
  gl.uniform3fv(u.colors,this.flatCols);
  NomosGlobeUniforms.bind(gl,this.surfaceProgram,gFrame);
  NomosMapFractalView.bind(gl,this.surfaceProgram,ref,ref,regionState??{contourDetail:fractalOn,fractalDpr:dpr,bendStrength:strength,fractalIntensity:intensity,sourceStrength,fractalModel,experimentActive:false,sharedMapFractal:true});
  gl.drawArrays(gl.TRIANGLES,0,3);
 }

 private bakeDomain(camera:Camera,pw:number,ph:number,lowRes=false,globe=false){
  const gl=this.gl;
  const pixel=camera.scale,maskCx=camera.x,maskCy=camera.y;
  const fboSpanX=pw*pixel,fboSpanY=ph*pixel;
  const maxDim=lowRes?2048:4096;
  const fboW=Math.min(maxDim,Math.max(2,Math.round(fboSpanX/pixel)));
  const fboH=Math.min(maxDim,Math.max(2,Math.round(fboSpanY/pixel)));
  const maskKey=[this.domainOrigin[0],this.domainOrigin[1],maskCx,maskCy,fboSpanX,fboSpanY,fboW,fboH,lowRes?'L':'H',globe].join(':');
  if(this.lastMaskKey!==maskKey){
   this.ensureMaskFbo(fboW,fboH);
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.maskFbo);
   gl.viewport(0,0,fboW,fboH);
   gl.disable(gl.BLEND);
   gl.clearColor(0,0,0,0);gl.clearStencil(0);
   gl.clear(gl.COLOR_BUFFER_BIT|gl.STENCIL_BUFFER_BIT);
   gl.enable(gl.STENCIL_TEST);gl.stencilMask(1);
   gl.useProgram(this.maskProgram);gl.bindVertexArray(this.domainVao);
   const halfX=Math.fround(fboSpanX*.5),halfY=Math.fround(fboSpanY*.5);
   const offsetX=Math.fround(this.domainOrigin[0]-maskCx),offsetY=Math.fround(this.domainOrigin[1]-maskCy);
   gl.uniform2f(this.uLoc.mHalfSpan,halfX,halfY);
   const firstCopy=globe?Math.ceil((maskCx-halfX-this.domainFullBounds[2]-pixel)/MERCATOR_WORLD_WIDTH):0;
   const lastCopy=globe?Math.floor((maskCx+halfX-this.domainFullBounds[0]+pixel)/MERCATOR_WORLD_WIDTH):0;
   for(let copy=firstCopy;copy<=lastCopy;copy++){
    const offset=offsetX+copy*MERCATOR_WORLD_WIDTH;
    gl.uniform2f(this.uLoc.mOffset,offset,offsetY);
    const view:Bounds=[-halfX-offset-pixel,-halfY-offsetY-pixel,halfX-offset+pixel,halfY-offsetY+pixel];
    for(const poly of this.domainRings){
     if(outsideMaskView(poly.bounds,view))continue;
     gl.colorMask(false,false,false,false);
     gl.stencilFunc(gl.ALWAYS,0,1);gl.stencilOp(gl.KEEP,gl.KEEP,gl.INVERT);
     for(const r of poly.rings)gl.drawArrays(gl.TRIANGLE_FAN,r.first,r.count);
     gl.colorMask(true,false,false,true);
     gl.uniform4f(this.uLoc.mColor,1,0,0,poly.homeSide);
     gl.stencilFunc(gl.NOTEQUAL,0,1);gl.stencilOp(gl.ZERO,gl.ZERO,gl.ZERO);
     gl.drawArrays(gl.TRIANGLE_STRIP,poly.quadFirst,4);
    }
   }
   gl.colorMask(true,true,true,true);
   gl.disable(gl.STENCIL_TEST);
   gl.bindFramebuffer(gl.FRAMEBUFFER,null);
   this.lastMaskKey=maskKey;
   this.bakedMaskOrigin={...camera};
   this.bakedMaskW=fboW;
   this.bakedMaskH=fboH;
   this.bakedDomainOriginKey=`${this.domainOrigin[0]}:${this.domainOrigin[1]}`;
   this.bakedInteractiveLowRes=lowRes;
   this.surfaceBakes++;
  }
 }

}
