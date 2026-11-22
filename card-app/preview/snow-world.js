import {
  CanvasTexture, DataTexture, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry,
  RGBAFormat, Scene, ShaderMaterial, Vector2, WebGLRenderer,
} from 'three'

const heightShader = `
  uniform sampler2D relief;
  uniform vec2 fieldSize;

  float hash(vec2 p) {
    vec3 q = fract(p.xyx * .1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  float noise(vec2 p) {
    vec2 k = floor(p), f = fract(p);
    vec2 a = f*f*(3.0-2.0*f);
    return mix(mix(hash(k),hash(k+vec2(1.,0.)),a.x),
      mix(hash(k+vec2(0.,1.)),hash(k+vec2(1.,1.)),a.x),a.y);
  }

  vec2 changes(vec2 uv) {
    return texture2D(relief,vec2(uv.x,1.0-uv.y)).rg * vec2(7.,3.3);
  }

  float terrain(vec2 p) {
    vec2 q = p * vec2(.76,1.);
    float drift = 5.1*noise(q*.014) + 2.6*noise(q*.041);
    float crust = .58*noise(q*.31) + .22*noise(q*1.34);
    return drift + crust;
  }

  float elevation(vec2 uv) {
    vec2 alteration = changes(uv);
    return terrain(uv*fieldSize) + alteration.y - alteration.x;
  }
`

const vertex = `
  ${heightShader}
  varying vec2 snowUv;
  void main() {
    snowUv = uv;
    vec3 displaced = position;
    displaced.z += elevation(uv) * .006;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced,1.);
  }
`

const fragment = `
  ${heightShader}
  uniform sampler2D landscape;
  uniform float velvet;
  uniform float sunSide;
  uniform float sand;
  varying vec2 snowUv;
  void main() {
    vec2 uv = snowUv;
    vec3 photo = texture2D(landscape,uv).rgb;
    vec2 altered = changes(uv);
    // Keep clear snow identical to the same point in the landscape texture.
    float nearbyRidge = sand > .5 ? changes(uv+vec2(.75*sunSide,.66)*4./fieldSize).y : 0.;
    if (altered.x + altered.y + nearbyRidge < .002) {
      gl_FragColor = vec4(photo,1.);
      return;
    }
    vec2 px = 1./fieldSize;
    vec2 p = uv*fieldSize;
    float groove = smoothstep(.35,4.8,altered.x);
    float ridge = smoothstep(.14,2.,altered.y);
    float here = elevation(uv);
    vec2 grad = vec2(elevation(uv+vec2(px.x,0.))-elevation(uv-vec2(px.x,0.)),
      elevation(uv+vec2(0.,px.y))-elevation(uv-vec2(0.,px.y))) * .43;
    vec3 normal = normalize(vec3(-grad,1.0));
    vec2 lightDirection = vec2(.75*sunSide,.66);
    vec3 sun = normalize(vec3(lightDirection,.77));
    float diffuse = clamp(dot(normal,sun),.0,1.);
    float shadow = 0.;
    for (int i=1; i<=5; i++) {
      float d = float(i)*mix(1.55,1.95,velvet);
      vec2 lightward = lightDirection*px*d;
      float blocker = elevation(uv+lightward)-here-d*.38;
      shadow = max(shadow,smoothstep(.2,2.4,blocker));
    }
    float crystals = noise(p*2.7)-.5;
    float clusters = noise(p*.41)-.5;
    // Cancel the lighting already present on the undisturbed terrain.
    // Only the change caused by the groove and displaced snow reaches the photo.
    vec2 originalSlope = vec2(
      terrain(p+vec2(1.,0.))-terrain(p-vec2(1.,0.)),
      terrain(p+vec2(0.,1.))-terrain(p-vec2(0.,1.))
    )*.43;
    float originalDiffuse = clamp(dot(normalize(vec3(-originalSlope,1.)),sun),0.,1.);
    float originalShadow = 0.;
    float baseHeight = terrain(p);
    for (int i=1; i<=5; i++) {
      float d = float(i)*mix(1.55,1.95,velvet);
      float blocker = terrain(p+lightDirection*d)-baseHeight-d*.38;
      originalShadow = max(originalShadow,smoothstep(.2,2.4,blocker));
    }

    float changedDirect = diffuse*(1.-shadow*.78);
    float originalDirect = originalDiffuse*(1.-originalShadow*.78);
    float localChange = clamp(changedDirect-originalDirect,-.58,.46);
    float compression = smoothstep(.04,1.2,altered.x);
    float displaced = smoothstep(.04,1.5,altered.y);
    float coverage = max(compression,displaced);
    float depthDarkening = mix(.11,mix(.31,.27,velvet),groove)*compression;
    float looseGrain = (crystals*.058+clusters*.061)*max(ridge,groove*.6);
    vec3 sunTint = vec3(1.06,1.,.94);
    vec3 color = photo*(1.-depthDarkening);
    if (sand > .5) {
      float trench = smoothstep(.08,2.5,altered.x);
      float grains = smoothstep(.16,1.4,altered.y);
      float bankShadow = smoothstep(.07,1.5,nearbyRidge)*shadow*(1.-coverage*.5);
      float sandGrain = (crystals*.30+clusters*.22)*max(grains,trench*.66);
      float sunlitBank = grains*(.035+max(0.,localChange)*.4);
      float sandLight = 1.-trench*.34 + localChange*.69*coverage + sandGrain - bankShadow*.27;
      gl_FragColor = vec4(clamp(photo*sandLight+sunlitBank*vec3(1.,.78,.48),0.,1.),1.);
      return;
    }
    vec3 powderBounce = vec3(.47,.57,.77);
    color = mix(color,powderBounce,velvet*groove*.48);
    color += photo*sunTint*(localChange*mix(.52,.35,velvet)*coverage+looseGrain);
    float softCrest = ridge*smoothstep(.015,.37,localChange);
    color += velvet*softCrest*.085*vec3(1.,.93,.82);
    gl_FragColor = vec4(clamp(color,0.,1.),1.);
  }
`

export function createSnowWorld(width,height,scale,background,velvet,sunSide,sand) {
  let engine
  try {
    engine = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  } catch {
    return null
  }
  engine.setPixelRatio(scale)
  engine.setSize(width,height,false)
  const cols = Math.ceil(width)
  const rows = Math.ceil(height)
  const samples = new Uint8Array(cols*rows*4)
  const relief = new DataTexture(samples,cols,rows,RGBAFormat)
  relief.minFilter = LinearFilter
  relief.magFilter = LinearFilter
  const landscape = new CanvasTexture(background)
  const shader = new ShaderMaterial({
    uniforms: { sand:{value:Number(sand)}, velvet:{value:Number(velvet)}, sunSide:{value:sunSide}, landscape:{value:landscape}, relief:{value:relief}, fieldSize:{value:new Vector2(cols,rows)} },
    vertexShader: vertex,
    fragmentShader: fragment,
  })
  const mesh = new Mesh(new PlaneGeometry(2,2,80,120),shader)
  const world = new Scene()
  world.add(mesh)
  const camera = new OrthographicCamera(-1,1,1,-1,.1,10)
  camera.position.z = 2
  return {
    draw(bed,bank,output) {
      if (engine.getContext().isContextLost()) return false
      for (let i=0;i<bed.length;i++) {
        const j=i*4
        samples[j]=Math.round(Math.min(1,-bed[i]/7)*255)
        samples[j+1]=Math.round(Math.min(1,bank[i]/3.3)*255)
      }
      relief.needsUpdate = true
      engine.render(world,camera)
      output.drawImage(engine.domElement,0,0,width,height)
      return true
    },
    dispose() {
      mesh.geometry.dispose()
      shader.dispose()
      relief.dispose()
      landscape.dispose()
      engine.dispose()
      engine.forceContextLoss()
    },
  }
}
