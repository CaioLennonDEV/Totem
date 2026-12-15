import * as THREE from 'three';

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const UI_FONT_FAMILY = "system-ui, -apple-system, 'Roboto', 'Segoe UI', sans-serif";

// Shared GLSL 3D value noise + FBM for GPU-baked spherical planet/cloud/moon maps
const GLSL_NOISE_3D = `
  float hash31(vec3 p) {
    p = fract(p * vec3(443.897, 441.423, 437.195));
    p += dot(p, p.yzx + 19.19);
    return fract((p.x + p.y) * p.z);
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);

    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));

    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);

    return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
  }

  float fbm3(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (int i = 0; i < 3; i++) {
      sum += amp * noise3(p);
      norm += amp;
      amp *= 0.5;
      p *= 2.05;
    }
    return sum / norm;
  }

  float fbm4(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (int i = 0; i < 4; i++) {
      sum += amp * noise3(p);
      norm += amp;
      amp *= 0.5;
      p *= 2.05;
    }
    return sum / norm;
  }

  float fbm5(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    for (int i = 0; i < 5; i++) {
      sum += amp * noise3(p);
      norm += amp;
      amp *= 0.5;
      p *= 2.05;
    }
    return sum / norm;
  }

  vec3 uvToSphereDir(vec2 uv) {
    float phi = (1.0 - uv.y) * 3.14159265;
    float theta = uv.x * 6.28318530;
    float sinPhi = sin(phi);
    return vec3(-cos(theta) * sinPhi, cos(phi), sin(theta) * sinPhi);
  }

  float samplePlanetElevation(vec3 n) {
    float warpX = fbm3(n * 2.1 + vec3(4.2, 0.0, 0.0)) - 0.5;
    float warpZ = fbm3(n * 2.1 + vec3(0.0, 7.1, 0.0)) - 0.5;
    vec3 warped = vec3(n.x + warpX * 0.45, n.y, n.z + warpZ * 0.45);
    return fbm5(warped * 2.6 + vec3(11.3, 3.7, 5.1));
  }
`;

const BAKE_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Fallback fast CPU noise (only used if renderer is omitted)
function cpuHash3(ix, iy, iz) {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1442695041)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function cpuNoise3(x, y, z) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = (x - ix) * (x - ix) * (3 - 2 * (x - ix));
  const fy = (y - iy) * (y - iy) * (3 - 2 * (y - iy));
  const fz = (z - iz) * (z - iz) * (3 - 2 * (z - iz));
  const a = cpuHash3(ix, iy, iz);
  const b = cpuHash3(ix + 1, iy, iz);
  const c = cpuHash3(ix, iy + 1, iz);
  const d = cpuHash3(ix + 1, iy + 1, iz);
  const e = cpuHash3(ix, iy, iz + 1);
  const f = cpuHash3(ix + 1, iy, iz + 1);
  const g = cpuHash3(ix, iy + 1, iz + 1);
  const h = cpuHash3(ix + 1, iy + 1, iz + 1);
  const x00 = a + (b - a) * fx;
  const x10 = c + (d - c) * fx;
  const x01 = e + (f - e) * fx;
  const x11 = g + (h - g) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1 = x01 + (x11 - x01) * fy;
  return y0 + (y1 - y0) * fz;
}

function createFallbackMaps(maxAniso) {
  const makeTex = (w, h, fillFn) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    fillFn(img.data, w, h);
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = maxAniso;
    return tex;
  };

  const albedoRough = makeTex(256, 128, (data, w, h) => {
    for (let y = 0; y < h; y++) {
      const phi = (1 - y / (h - 1)) * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let x = 0; x < w; x++) {
        const th = (x / w) * Math.PI * 2;
        const nx = -Math.cos(th) * sp;
        const ny = cp;
        const nz = Math.sin(th) * sp;
        const elev = 0.65 * cpuNoise3(nx * 2.8 + 11, ny * 2.8 + 3, nz * 2.8 + 5) + 0.35 * cpuNoise3(nx * 6, ny * 6, nz * 6);
        const i = (y * w + x) * 4;
        if (Math.abs(cp) > 0.85) {
          data[i] = 215; data[i + 1] = 225; data[i + 2] = 238; data[i + 3] = 0;
        } else if (elev < 0.52) {
          data[i] = 16; data[i + 1] = 62; data[i + 2] = 118; data[i + 3] = 255;
        } else {
          data[i] = 48; data[i + 1] = 98; data[i + 2] = 52; data[i + 3] = 0;
        }
      }
    }
  });

  const reliefNight = makeTex(256, 128, (data, w, h) => {
    for (let i = 0; i < w * h * 4; i += 4) {
      data[i] = 128; data[i + 1] = 128; data[i + 2] = 128; data[i + 3] = 0;
    }
  });

  const clouds = makeTex(256, 128, (data, w, h) => {
    for (let y = 0; y < h; y++) {
      const phi = (1 - y / (h - 1)) * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let x = 0; x < w; x++) {
        const th = (x / w) * Math.PI * 2;
        const n = cpuNoise3(-Math.cos(th) * sp * 4 + 30, cp * 6, Math.sin(th) * sp * 4 + 12);
        const a = Math.max(0, Math.min(220, Math.round((n - 0.52) * 520)));
        const i = (y * w + x) * 4;
        data[i] = 240; data[i + 1] = 246; data[i + 2] = 255; data[i + 3] = a;
      }
    }
  });

  const moon = makeTex(128, 64, (data, w, h) => {
    for (let i = 0; i < w * h * 4; i += 4) {
      data[i] = 140; data[i + 1] = 138; data[i + 2] = 135; data[i + 3] = 255;
    }
  });
  moon.colorSpace = THREE.SRGBColorSpace;

  return {
    albedoRoughTex: albedoRough,
    reliefNightTex: reliefNight,
    cloudTex: clouds,
    moonTex: moon,
    rebake: () => { },
  };
}

/**
 * Bakes high-resolution (1024x512) spherical planet, night-lights, relief, cloud, and moon
 * textures on the GPU in ~10ms, avoiding a 2-4s CPU startup stall on mobile devices.
 */
function createGpuBakedPlanetMaps(renderer, maxAniso) {
  if (!renderer) {
    return createFallbackMaps(maxAniso);
  }

  const makeRT = (w, h) => {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: true,
    });
    rt.texture.anisotropy = maxAniso;
    return rt;
  };

  const albedoRoughRT = makeRT(1024, 512);
  const reliefNightRT = makeRT(1024, 512);
  const cloudRT = makeRT(1024, 512);
  const moonRT = makeRT(512, 256);

  const bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);

  // Pass 1: Planet Albedo (Linear RGB) + Ocean Gloss Mask (A)
  const albedoMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: `
      varying vec2 vUv;
      ${GLSL_NOISE_3D}
      void main() {
        vec3 n = uvToSphereDir(vUv);
        float absLat = abs(n.y);
        float elev = samplePlanetElevation(n);
        float detail = fbm3(n * 11.0 + vec3(1.7, 0.0, 8.9));
        float moisture = fbm4(n * 3.8 + vec3(21.0, 9.0, 14.0));

        float seaLevel = 0.51;
        float iceThreshold = 0.84 - detail * 0.08;

        vec3 col;
        float gloss = 0.0;

        if (absLat > iceThreshold) {
          col = vec3(0.88 + detail * 0.09, 0.92 + detail * 0.06, 0.96 + detail * 0.04);
          gloss = 0.14;
        } else if (elev < seaLevel) {
          float depth = clamp((seaLevel - elev) / 0.22, 0.0, 1.0);
          float shelf = 1.0 - depth;
          vec3 shallowCol = vec3(0.14, 0.48, 0.64);
          vec3 deepCol = vec3(0.025, 0.11, 0.28);
          col = mix(shallowCol, deepCol, depth) + vec3(0.02, 0.08, 0.09) * shelf * shelf;
          gloss = 1.0;
        } else {
          float h = clamp((elev - seaLevel) / 0.28, 0.0, 1.0);
          float ridge = pow(h, 1.32) + (detail - 0.5) * 0.18;

          if (ridge > 0.68) {
            col = vec3(0.88, 0.90, 0.94);
          } else if (ridge > 0.44) {
            col = mix(vec3(0.36, 0.32, 0.28), vec3(0.52, 0.47, 0.42), detail);
          } else if (moisture < 0.43 && absLat < 0.56) {
            col = mix(vec3(0.70, 0.54, 0.35), vec3(0.55, 0.42, 0.28), detail);
          } else {
            col = mix(vec3(0.14, 0.33, 0.16), vec3(0.28, 0.46, 0.22), clamp(moisture * 0.6 + detail * 0.4, 0.0, 1.0));
          }

          float coastBlend = clamp(h / 0.085, 0.0, 1.0);
          col = mix(vec3(0.16, 0.39, 0.44), col, coastBlend);
          gloss = 0.0;
        }

        // Convert artistic sRGB palette to linear for physically consistent lighting
        vec3 linearCol = pow(clamp(col, 0.0, 1.0), vec3(2.2));
        gl_FragColor = vec4(linearCol, gloss);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  // Pass 2: Spherical Relief Gradient (RG) + Land Mask (B) + Night-Side City Lights (A)
  const reliefNightMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: `
      varying vec2 vUv;
      ${GLSL_NOISE_3D}
      void main() {
        vec3 n = uvToSphereDir(vUv);
        float seaLevel = 0.51;
        float elev = samplePlanetElevation(n);
        float landMask = smoothstep(seaLevel - 0.008, seaLevel + 0.014, elev);
        float absLat = abs(n.y);

        // Compute tangent-plane elevation derivatives for crisp bump normals
        vec3 upRef = abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(cross(upRef, n));
        vec3 B = normalize(cross(n, T));
        float eps = 0.006;

        float eU = max(seaLevel, samplePlanetElevation(normalize(n + T * eps)));
        float eV = max(seaLevel, samplePlanetElevation(normalize(n + B * eps)));
        float eC = max(seaLevel, elev);

        float detailU = fbm3(normalize(n + T * eps) * 14.0 + vec3(3.1, 1.4, 7.2));
        float detailV = fbm3(normalize(n + B * eps) * 14.0 + vec3(3.1, 1.4, 7.2));
        float detailC = fbm3(n * 14.0 + vec3(3.1, 1.4, 7.2));

        float dU = ((eU - eC) * 42.0 + (detailU - detailC) * 6.0) * landMask;
        float dV = ((eV - eC) * 42.0 + (detailV - detailC) * 6.0) * landMask;

        // Clustered night-side orbital city lights on temperate coastal lowlands
        float h = clamp((elev - seaLevel) / 0.28, 0.0, 1.0);
        float coastFavor = smoothstep(0.0, 0.04, h) * (1.0 - smoothstep(0.18, 0.52, h));
        float temperate = 1.0 - smoothstep(0.48, 0.76, absLat);
        float region = fbm3(n * 7.5 + vec3(9.4, 2.3, 15.7));
        float sprawl = noise3(n * 34.0 + vec3(2.1, 8.7, 4.3));
        float sparkles = noise3(n * 78.0 + vec3(12.0, 5.2, 1.9));
        float cities = smoothstep(0.50, 0.72, region)
          * smoothstep(0.56, 0.86, sprawl)
          * (0.35 + 0.65 * smoothstep(0.45, 0.88, sparkles))
          * landMask * temperate * (0.35 + 0.65 * coastFavor);

        gl_FragColor = vec4(
          clamp(dU * 0.5 + 0.5, 0.0, 1.0),
          clamp(dV * 0.5 + 0.5, 0.0, 1.0),
          landMask,
          clamp(cities * 1.45, 0.0, 1.0)
        );
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  // Pass 3: Swirled Volumetric Cloud Layer
  const cloudBakeMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: `
      varying vec2 vUv;
      ${GLSL_NOISE_3D}
      void main() {
        vec3 n = uvToSphereDir(vUv);
        float swirl = fbm4(vec3(n.x * 2.4, n.y * 4.5, n.z * 2.4));
        vec3 sw = vec3((n.x + swirl * 0.62) * 4.3 + 30.0, n.y * 6.6, (n.z + swirl * 0.62) * 4.3 + 12.0);
        float wisps = fbm4(sw);
        float fine = fbm3(n * 13.0 + vec3(5.0, 2.0, 9.0));
        float density = clamp((wisps - 0.49) * 3.05 + (fine - 0.5) * 0.22, 0.0, 1.0);
        float alpha = smoothstep(0.04, 0.85, density) * 0.88;
        gl_FragColor = vec4(0.95, 0.97, 1.0, alpha);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  // Pass 4: Cratered Rocky Moon
  const moonBakeMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: `
      varying vec2 vUv;
      ${GLSL_NOISE_3D}
      void main() {
        vec3 n = uvToSphereDir(vUv);
        float base = fbm4(n * 3.5 + vec3(5.0, 0.0, 2.0));
        float craters = abs(fbm3(n * 11.5) - 0.5) * 2.0;
        float shade = clamp(0.36 + base * 0.38 - (1.0 - craters) * 0.16, 0.08, 0.92);
        vec3 linearMoon = pow(vec3(shade, shade * 0.98, shade * 0.95), vec3(2.2));
        gl_FragColor = vec4(linearMoon, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });

  const bakeScene = new THREE.Scene();
  const bakeQuad = new THREE.Mesh(quadGeo, albedoMat);
  bakeScene.add(bakeQuad);

  function rebake() {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevToneMapping = renderer.toneMapping;
    const prevScissorTest = renderer.getScissorTest();

    renderer.setScissorTest(false);
    renderer.autoClear = true;
    renderer.toneMapping = THREE.NoToneMapping;

    bakeQuad.material = albedoMat;
    renderer.setRenderTarget(albedoRoughRT);
    renderer.render(bakeScene, bakeCamera);

    bakeQuad.material = reliefNightMat;
    renderer.setRenderTarget(reliefNightRT);
    renderer.render(bakeScene, bakeCamera);

    bakeQuad.material = cloudBakeMat;
    renderer.setRenderTarget(cloudRT);
    renderer.render(bakeScene, bakeCamera);

    bakeQuad.material = moonBakeMat;
    renderer.setRenderTarget(moonRT);
    renderer.render(bakeScene, bakeCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.toneMapping = prevToneMapping;
    renderer.setScissorTest(prevScissorTest);
  }

  rebake();

  if (renderer.domElement) {
    renderer.domElement.addEventListener('webglcontextrestored', rebake);
  }

  return {
    albedoRoughTex: albedoRoughRT.texture,
    reliefNightTex: reliefNightRT.texture,
    cloudTex: cloudRT.texture,
    moonTex: moonRT.texture,
    rebake,
  };
}

/**
 * Generates a lightweight procedural deep-space PMREM environment map once
 * so metallic PBR materials (e.g. RobotCompanion steel) reflect sun & planetary bounce.
 */
function ensureSpaceEnvironmentMap(scene, renderer) {
  if (!renderer || scene.environment) return;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#071226');

  const disposables = [];
  const addLightCard = (geo, color, pos, lookAtZero = true) => {
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    if (lookAtZero) mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
    disposables.push(geo, mat);
  };

  // Warm distant sun key reflection
  addLightCard(new THREE.CircleGeometry(3.5, 16), new THREE.Color('#fff5e0').multiplyScalar(4.0), new THREE.Vector3(-12, 7, 10));
  // Bright cyan-blue planetary bounce glow
  addLightCard(new THREE.PlaneGeometry(18, 12), new THREE.Color('#2ca8ff').multiplyScalar(1.8), new THREE.Vector3(6, -5, -12));
  // Cool rim fill from above/right
  addLightCard(new THREE.PlaneGeometry(14, 8), new THREE.Color('#7be8ff').multiplyScalar(1.1), new THREE.Vector3(10, 8, 6));
  // Subtle indigo cosmic back fill
  addLightCard(new THREE.PlaneGeometry(14, 10), new THREE.Color('#304c8a').multiplyScalar(0.8), new THREE.Vector3(-8, -4, -10));

  const envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;

  disposables.forEach((d) => d.dispose());
  pmrem.dispose();
}

function createGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
  grad.addColorStop(0.0, 'rgba(255, 255, 248, 1.0)');
  grad.addColorStop(0.15, 'rgba(255, 232, 185, 0.92)');
  grad.addColorStop(0.4, 'rgba(255, 185, 110, 0.34)');
  grad.addColorStop(1.0, 'rgba(255, 150, 70, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function createStartPanelTexture(maxAniso) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 614;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, 1024, 614);

  // Deep high-contrast holographic card (semi-translucent for AR/VR camera passthrough)
  ctx.fillStyle = 'rgba(4, 12, 26, 0.84)';
  drawRoundedRect(ctx, 14, 14, 996, 586, 36);
  ctx.fill();

  // Outer glowing cyan frame
  ctx.strokeStyle = '#3eeeff';
  ctx.lineWidth = 7;
  drawRoundedRect(ctx, 14, 14, 996, 586, 36);
  ctx.stroke();

  // Subtle top header glow strip
  const topGrad = ctx.createLinearGradient(0, 20, 0, 165);
  topGrad.addColorStop(0, 'rgba(0, 185, 245, 0.22)');
  topGrad.addColorStop(1, 'rgba(0, 185, 245, 0.0)');
  ctx.fillStyle = topGrad;
  drawRoundedRect(ctx, 22, 22, 980, 145, 28);
  ctx.fill();

  // Sci-fi corner accent bars
  ctx.fillStyle = '#ff9d3f';
  ctx.fillRect(46, 38, 120, 7);
  ctx.fillRect(858, 569, 120, 7);

  // Title (bold 74px)
  ctx.fillStyle = '#8ef7ff';
  ctx.font = `bold 74px ${UI_FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ROBO INOVAÇÃO', 512, 118);

  // Subtle divider above footer micro-hint
  ctx.strokeStyle = 'rgba(62, 238, 255, 0.26)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(64, 488);
  ctx.lineTo(960, 488);
  ctx.stroke();

  // Footer micro-hint for VR gaze & voice activation
  ctx.fillStyle = '#c8f4ff';
  ctx.font = `600 30px ${UI_FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Olhe para COMEÇAR ou diga "COMEÇAR"', 512, 536);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function createPillGlowTexture(maxAniso) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 512, 256);

  // Soft, smooth feathered elliptical halo without hard rectangle edges
  const grad = ctx.createRadialGradient(256, 128, 30, 256, 128, 220);
  grad.addColorStop(0, 'rgba(94, 242, 255, 0.75)');
  grad.addColorStop(0.35, 'rgba(62, 238, 255, 0.38)');
  grad.addColorStop(0.7, 'rgba(14, 140, 230, 0.10)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function createStartButtonTexture(maxAniso, hovered = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 250;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, 768, 250);

  // High-contrast, vibrant sci-fi gradient
  const grad = ctx.createLinearGradient(0, 8, 0, 242);
  if (hovered) {
    grad.addColorStop(0, '#0a62bd');
    grad.addColorStop(0.5, '#0e82cc');
    grad.addColorStop(1, '#12a4d4');
  } else {
    grad.addColorStop(0, '#043575');
    grad.addColorStop(0.5, '#074e99');
    grad.addColorStop(1, '#0964b0');
  }

  // Rounded pill body
  ctx.fillStyle = grad;
  drawRoundedRect(ctx, 10, 10, 748, 230, 32);
  ctx.fill();

  // Subtle glossy specular sheen on top half
  const sheenGrad = ctx.createLinearGradient(0, 10, 0, 120);
  sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
  sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = sheenGrad;
  drawRoundedRect(ctx, 14, 14, 740, 106, 26);
  ctx.fill();

  // Glowing neon border with smooth rounded stroke
  ctx.strokeStyle = hovered ? '#ffffff' : '#5ef2ff';
  ctx.lineWidth = hovered ? 12 : 9;
  drawRoundedRect(ctx, 10, 10, 748, 230, 32);
  ctx.stroke();

  // Crisp high-legibility bold label with deep drop-shadow
  ctx.font = `800 96px ${UI_FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(2, 10, 24, 0.65)';
  ctx.fillText('COMEÇAR', 384, 134);

  ctx.fillStyle = '#ffffff';
  ctx.fillText('COMEÇAR', 384, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

export function createSpaceEnvironment(scene, renderer = null) {
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy
    ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
    : 4;
  const getPixelRatio = () =>
    renderer?.getPixelRatio ? renderer.getPixelRatio() : Math.min(window.devicePixelRatio || 1, 2);

  scene.background = new THREE.Color('#01030a');
  scene.fog = null;

  ensureSpaceEnvironmentMap(scene, renderer);

  // Low deep-space ambient so planet terminator stays dramatic while robot retains readability
  const hemi = new THREE.HemisphereLight('#68b4f0', '#060c1a', 0.22);
  scene.add(hemi);

  // Lightweight procedural Milky Way & deep-space nebula skydome (1 draw call)
  const skyDomeMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        // Tilted galactic plane normal
        vec3 galNormal = normalize(vec3(0.32, 0.84, -0.44));
        float planeDist = abs(dot(d, galNormal));
        float band = exp(-planeDist * planeDist * 11.5);

        // Smooth multi-frequency cosmic dust modulation (no heavy octaves)
        float w1 = 0.5 + 0.5 * sin(d.x * 5.2 + d.z * 4.1 + d.y * 2.8);
        float w2 = 0.5 + 0.5 * cos(d.z * 7.8 - d.x * 6.3 + d.y * 4.7);
        float nebula = band * (0.45 + 0.55 * w1 * w2);

        vec3 voidCol = vec3(0.005, 0.011, 0.028);
        vec3 indigoBand = vec3(0.030, 0.068, 0.165);
        vec3 tealDust = vec3(0.026, 0.115, 0.185);
        vec3 violetCore = vec3(0.085, 0.042, 0.145);

        vec3 col = voidCol;
        col += indigoBand * band * 0.85;
        col += tealDust * nebula * 0.72;
        col += violetCore * pow(nebula, 2.2) * 0.65;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(235, 24, 16), skyDomeMat);
  scene.add(skyDome);

  // Deep 360 DPR-scaled twinkling starfield (35% along galactic plane, 65% uniform)
  const starCount = 2400;
  const starPos = new Float32Array(starCount * 3);
  const starColors = new Float32Array(starCount * 3);
  const starSizes = new Float32Array(starCount);
  const starPhases = new Float32Array(starCount);
  const starSpeeds = new Float32Array(starCount);
  const palette = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#9be8ff'),
    new THREE.Color('#ffe4bd'),
    new THREE.Color('#cfe7ff'),
  ];

  const galNormal = new THREE.Vector3(0.32, 0.84, -0.44).normalize();
  const galU = new THREE.Vector3().crossVectors(UP_AXIS, galNormal).normalize();
  const galV = new THREE.Vector3().crossVectors(galNormal, galU).normalize();
  const tmpStarDir = new THREE.Vector3();

  for (let i = 0; i < starCount; i++) {
    const r = 70 + Math.random() * 105;
    if (i < starCount * 0.35) {
      // Concentrated near galactic plane to blend naturally with skydome
      const angle = Math.random() * Math.PI * 2;
      const spread = (Math.random() + Math.random() - 1.0) * 0.28;
      tmpStarDir
        .copy(galU)
        .multiplyScalar(Math.cos(angle))
        .addScaledVector(galV, Math.sin(angle))
        .addScaledVector(galNormal, spread)
        .normalize();
    } else {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      tmpStarDir.set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
    }

    starPos[i * 3] = tmpStarDir.x * r;
    starPos[i * 3 + 1] = tmpStarDir.y * r;
    starPos[i * 3 + 2] = tmpStarDir.z * r;

    const col = palette[i % palette.length];
    const brightness = 0.65 + Math.random() * 0.35;
    starColors[i * 3] = col.r * brightness;
    starColors[i * 3 + 1] = col.g * brightness;
    starColors[i * 3 + 2] = col.b * brightness;

    starSizes[i] = 1.7 + Math.pow(Math.random(), 2.3) * 3.8;
    starPhases[i] = Math.random() * Math.PI * 2;
    starSpeeds[i] = 1.2 + Math.random() * 3.2;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('aColor', new THREE.BufferAttribute(starColors, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
  starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));
  starGeo.setAttribute('aSpeed', new THREE.BufferAttribute(starSpeeds, 1));

  const starMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: getPixelRatio() },
      uSurge: { value: 1.0 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      attribute float aSpeed;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uSurge;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float twinkle = 0.5 + 0.5 * sin(uTime * aSpeed + aPhase);
        float rush = 1.0 - clamp(uSurge, 0.0, 1.0);
        float rushCurve = rush * rush;

        vec3 pos = position;
        if (rush > 0.001) {
          // Concentrate stars ahead in a cosmic wave that rushes toward and around the player
          pos.xy *= mix(1.0, 0.12, rushCurve);
          pos.z = mix(pos.z, -abs(pos.z) * 0.55 - 82.0, rushCurve);
        }

        vColor = mix(aColor, vec3(0.75, 0.95, 1.0), rush * 0.55);
        vAlpha = (0.38 + 0.62 * twinkle) * (1.0 + rush * 0.6);
        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        float pxSize = aSize * (1.0 + rush * 0.85) * uPixelRatio * (0.76 + 0.48 * twinkle) * (175.0 / max(1.0, -mvPos.z));
        gl_PointSize = clamp(pxSize, 2.0 * uPixelRatio, 13.5 * uPixelRatio);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec2 cxy = 2.0 * gl_PointCoord - 1.0;
        float d = dot(cxy, cxy);
        if (d > 1.0) discard;
        float core = exp(-d * 4.2);
        gl_FragColor = vec4(vColor, core * vAlpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const starfield = new THREE.Points(starGeo, starMat);
  scene.add(starfield);

  // =========================================================================
  // Unified Experience Anchor Frame (rotates/translates with player's heading)
  // =========================================================================
  const experienceRoot = new THREE.Group();
  scene.add(experienceRoot);
  experienceRoot.add(skyDome);
  experienceRoot.add(starfield);

  // Local fill light attached to experienceRoot so the robot is always cleanly lit
  const localFill = new THREE.PointLight('#a6e3ff', 1.45, 9.0, 1.5);
  localFill.position.set(1.3, 2.2, 0.8);
  experienceRoot.add(localFill);

  // Shared glow sprite texture (created once, reused by Sun, Comets & Warp Arrival Flash)
  const sharedGlowTex = createGlowTexture();

  // Distant Sun direction in experienceRoot local space & synchronized world space
  const baseSunDir = new THREE.Vector3(-0.72, 0.36, 0.59).normalize();
  const worldSunDir = baseSunDir.clone();

  const sunLight = new THREE.DirectionalLight('#fff6e8', 3.0);
  sunLight.position.copy(baseSunDir).multiplyScalar(80);
  experienceRoot.add(sunLight);
  experienceRoot.add(sunLight.target);

  const sunSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: sharedGlowTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    })
  );
  sunSprite.position.copy(baseSunDir).multiplyScalar(135);
  sunSprite.scale.set(22, 22, 1);
  sunSprite.visible = false;
  experienceRoot.add(sunSprite);

  // =========================================================================
  // Pooled Volumetric Comets (zero runtime geometry/shader allocation)
  // =========================================================================
  const COMET_POOL_SIZE = 3;
  const cometPool = [];
  const sharedCometTailGeo = new THREE.ConeGeometry(0.45, 1.0, 14, 1, true);
  // Tip at (0,0,0), flaring backward along -Z from 0 to -1
  sharedCometTailGeo.translate(0, -0.5, 0);
  sharedCometTailGeo.rotateX(Math.PI / 2);

  const cometWarmHead = new THREE.Color('#ffdcb0');
  const cometCoolHead = new THREE.Color('#b8f4ff');
  const cometWarmTail = new THREE.Color('#ff9d47');
  const cometCoolTail = new THREE.Color('#38d4ff');

  for (let i = 0; i < COMET_POOL_SIZE; i++) {
    const group = new THREE.Group();
    group.visible = false;

    const headMat = new THREE.SpriteMaterial({
      map: sharedGlowTex,
      color: cometCoolHead.clone(),
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const head = new THREE.Sprite(headMat);
    head.scale.set(2.2, 2.2, 1);
    group.add(head);

    const tailMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: cometCoolTail.clone() },
        uOpacity: { value: 0 },
      },
      vertexShader: `
        varying float vAlong;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          vAlong = uv.y;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlong;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          // Fade cleanly from bright at the comet head (vAlong=0) to invisible at tail tip (vAlong=1)
          float fade = pow(clamp(1.0 - vAlong, 0.0, 1.0), 1.75);
          float edgeSoft = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.35);
          gl_FragColor = vec4(uColor, fade * edgeSoft * uOpacity);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const tail = new THREE.Mesh(sharedCometTailGeo, tailMat);
    group.add(tail);

    experienceRoot.add(group);
    cometPool.push({
      group,
      head,
      tail,
      tailMat,
      active: false,
      velocity: new THREE.Vector3(),
      age: 0,
      duration: 4.0,
    });
  }

  let nextCometTimer = 2.8;
  const _cometCenter = new THREE.Vector3();
  const _cometTangent = new THREE.Vector3();
  const _COMET_Z_AXIS = new THREE.Vector3(0, 0, 1);

  function spawnComet() {
    const slot = cometPool.find((c) => !c.active);
    if (!slot) return;

    const isWarm = Math.random() < 0.35;
    slot.head.material.color.copy(isWarm ? cometWarmHead : cometCoolHead);
    slot.tailMat.uniforms.uColor.value.copy(isWarm ? cometWarmTail : cometCoolTail);

    const tailLen = 9.5 + Math.random() * 6.5;
    slot.tail.scale.set(1, 1, tailLen);

    // Spawn high in the celestial vault in front hemisphere (-Z)
    const dist = 38 + Math.random() * 22;
    const yawFromForward = (Math.random() - 0.5) * 1.8; // ~±52 deg around forward
    const elev = 0.22 + Math.random() * 0.45; // strictly elevated in upper sky
    const cosE = Math.cos(elev);
    _cometCenter.set(
      Math.sin(yawFromForward) * cosE * dist,
      Math.sin(elev) * dist + 3.5,
      -Math.cos(yawFromForward) * cosE * dist
    );

    // Shooting stars strictly fall diagonally downwards with consistent celestial trajectory
    const fallSlope = -0.32 - Math.random() * 0.22;
    _cometTangent
      .set(
        0.82 + Math.random() * 0.24,
        fallSlope,
        -0.15 + (Math.random() - 0.5) * 0.2
      )
      .normalize();

    const speed = 16 + Math.random() * 12;
    const duration = 3.0 + Math.random() * 1.8;

    slot.group.position.copy(_cometCenter).addScaledVector(_cometTangent, -speed * duration * 0.5);

    // Align head along +velocity and tail directly behind along -velocity without gimbal flips
    slot.group.quaternion.setFromUnitVectors(_COMET_Z_AXIS, _cometTangent);

    slot.velocity.copy(_cometTangent).multiplyScalar(speed);
    slot.age = 0;
    slot.duration = duration;
    slot.active = true;
    slot.head.material.opacity = 0;
    slot.tailMat.uniforms.uOpacity.value = 0;
    slot.group.visible = true;
  }

  // =========================================================================
  // GPU-Driven Hyperspace Warp Tunnel (Instanced Ribbons + Cylinder + Flash)
  // =========================================================================
  const warpGroup = new THREE.Group();
  warpGroup.position.set(0, 1.6, 0);
  warpGroup.visible = false;
  experienceRoot.add(warpGroup);

  const WARP_COUNT = 380;
  const baseRibbon = new THREE.PlaneGeometry(1, 1);
  const warpInstGeo = new THREE.InstancedBufferGeometry();
  warpInstGeo.setIndex(baseRibbon.getIndex().clone());
  warpInstGeo.setAttribute('position', baseRibbon.getAttribute('position').clone());
  warpInstGeo.setAttribute('uv', baseRibbon.getAttribute('uv').clone());
  warpInstGeo.instanceCount = WARP_COUNT;

  const warpSeedsArr = new Float32Array(WARP_COUNT * 4);
  const warpStyleArr = new Float32Array(WARP_COUNT * 2);
  for (let i = 0; i < WARP_COUNT; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 1.9 + Math.pow(Math.random(), 0.85) * 15.5;
    const zPhase = Math.random();
    const speedMult = 0.65 + Math.random() * 0.75;

    warpSeedsArr[i * 4] = angle;
    warpSeedsArr[i * 4 + 1] = radius;
    warpSeedsArr[i * 4 + 2] = zPhase;
    warpSeedsArr[i * 4 + 3] = speedMult;

    warpStyleArr[i * 2] = 0.045 + Math.random() * 0.075;
    warpStyleArr[i * 2 + 1] = Math.random();
  }
  warpInstGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(warpSeedsArr, 4));
  warpInstGeo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(warpStyleArr, 2));
  baseRibbon.dispose();

  const warpRibbonMat = new THREE.ShaderMaterial({
    uniforms: {
      uTravel: { value: 0 },
      uStreakLen: { value: 1.0 },
      uBell: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: `
      attribute vec4 aSeed;
      attribute vec2 aStyle;
      uniform float uTravel;
      uniform float uStreakLen;
      uniform float uBell;
      varying vec2 vUv;
      varying float vColorMix;
      varying float vDepthFade;

      void main() {
        vUv = uv;
        vColorMix = aStyle.y;

        float span = 112.0;
        float z = -94.0 + mod(aSeed.z * span + uTravel * aSeed.w, span);

        float angle = aSeed.x;
        float radius = aSeed.y;
        vec3 center = vec3(cos(angle) * radius, sin(angle) * radius, z);
        vec3 tangent = vec3(-sin(angle), cos(angle), 0.0);

        float width = aStyle.x * (0.75 + 0.75 * uBell);
        float len = uStreakLen * (0.65 + 0.65 * aSeed.w);

        vec3 localPos = center + tangent * (position.x * width) + vec3(0.0, 0.0, position.y * len);

        float farFade = smoothstep(-94.0, -72.0, z);
        float nearFade = smoothstep(18.0, 3.5, z);
        vDepthFade = farFade * nearFade;

        gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec2 vUv;
      varying float vColorMix;
      varying float vDepthFade;
      void main() {
        float across = abs(vUv.x - 0.5) * 2.0;
        float core = exp(-across * across * 6.5);
        float along = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.90, vUv.y);
        float hotHead = pow(smoothstep(0.55, 1.0, vUv.y), 2.0) * exp(-across * across * 16.0);

        vec3 cyanCol = vec3(0.32, 0.92, 1.0);
        vec3 violetCol = vec3(0.46, 0.54, 1.0);
        vec3 baseCol = mix(cyanCol, violetCol, vColorMix);
        vec3 col = mix(baseCol, vec3(1.0), clamp(hotHead + core * 0.45, 0.0, 1.0));

        float alpha = (core * along + hotHead * 0.55) * vDepthFade * uOpacity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const warpStreaks = new THREE.Mesh(warpInstGeo, warpRibbonMat);
  warpStreaks.frustumCulled = false;
  warpGroup.add(warpStreaks);

  // Subtle peripheral hyperspace energy cylinder
  const warpTunnelGeo = new THREE.CylinderGeometry(13.0, 13.0, 96, 28, 1, true);
  warpTunnelGeo.rotateX(Math.PI / 2);
  const warpTunnelMat = new THREE.ShaderMaterial({
    uniforms: {
      uScroll: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uScroll;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float angle = vUv.x * 6.2831853;
        float streak1 = pow(0.5 + 0.5 * sin(angle * 16.0 + uScroll * 1.4), 4.0);
        float streak2 = pow(0.5 + 0.5 * sin(angle * 29.0 - uScroll * 2.1 + vUv.y * 8.0), 5.0);
        float pulse = 0.5 + 0.5 * sin(vUv.y * 18.0 - uScroll * 9.0);
        float endFade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.72, vUv.y);

        vec3 col = mix(vec3(0.08, 0.52, 0.95), vec3(0.45, 0.28, 0.95), streak2);
        float alpha = (streak1 * 0.45 + streak2 * 0.55) * (0.45 + 0.55 * pulse) * endFade * uOpacity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const warpTunnelMesh = new THREE.Mesh(warpTunnelGeo, warpTunnelMat);
  warpTunnelMesh.position.z = -38;
  warpTunnelMesh.frustumCulled = false;
  warpGroup.add(warpTunnelMesh);

  // Soft arrival flash halo (masks emergence into orbit without distorting stereo FOV)
  const warpFlashMat = new THREE.SpriteMaterial({
    map: sharedGlowTex,
    color: new THREE.Color('#a8f0ff'),
    blending: THREE.AdditiveBlending,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const warpFlash = new THREE.Sprite(warpFlashMat);
  warpFlash.position.set(0, 0, -26);
  warpFlash.scale.set(34, 34, 1);
  warpGroup.add(warpFlash);

  let warpTravel = 0;

  // =========================================================================
  // Realistic Orbiting Exoplanet + Clouds + Atmospheres + Ring + Moon
  // =========================================================================
  const planetRadius = 13.5;
  const planetTargetPos = new THREE.Vector3(5.5, -4.5, -25.5);

  const planetGroup = new THREE.Group();
  planetGroup.position.copy(planetTargetPos);
  planetGroup.scale.setScalar(1.0);
  planetGroup.rotation.z = 0.38;
  planetGroup.rotation.x = 0.12;
  planetGroup.visible = false; // Hidden at start of game in menu mode
  experienceRoot.add(planetGroup);

  const bakedMaps = createGpuBakedPlanetMaps(renderer, maxAniso);

  // Planet surface shader: GPU-baked 1024x512 albedo, normal relief, ocean glint,
  // cloud shadow, and subtle golden night-side city lights
  const planetMat = new THREE.ShaderMaterial({
    uniforms: {
      uAlbedoRough: { value: bakedMaps.albedoRoughTex },
      uReliefNight: { value: bakedMaps.reliefNightTex },
      uClouds: { value: bakedMaps.cloudTex },
      uCloudShiftU: { value: 0 },
      uSunDir: { value: worldSunDir.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec3 nLoc = normalize(normal);
        vec3 upRef = abs(nLoc.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 tLoc = normalize(cross(upRef, nLoc));
        vec3 bLoc = normalize(cross(nLoc, tLoc));

        mat3 m3 = mat3(modelMatrix);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(m3 * nLoc);
        vWorldTangent = normalize(m3 * tLoc);
        vWorldBitangent = normalize(m3 * bLoc);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uAlbedoRough;
      uniform sampler2D uReliefNight;
      uniform sampler2D uClouds;
      uniform float uCloudShiftU;
      uniform vec3 uSunDir;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;
      varying vec3 vWorldPos;

      void main() {
        vec4 albedoRough = texture2D(uAlbedoRough, vUv);
        vec4 reliefNight = texture2D(uReliefNight, vUv);

        vec3 albedo = albedoRough.rgb;
        float gloss = albedoRough.a;
        vec2 slope = (reliefNight.rg - 0.5) * 2.0;
        float cityLights = reliefNight.a;

        // Reconstruct perturbed normal using spherical tangent frame matching bake pass
        vec3 Nbase = normalize(vWorldNormal);
        vec3 T = normalize(vWorldTangent);
        vec3 B = normalize(vWorldBitangent);
        vec3 N = normalize(Nbase - T * slope.x * 0.42 - B * slope.y * 0.42);

        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float sunDotMacro = dot(Nbase, L);
        float ndotl = max(0.0, dot(N, L));
        float dayWrap = smoothstep(-0.14, 0.18, sunDotMacro);

        // Subtle cloud shadow offset slightly opposite sun
        vec2 cloudUv = vec2(fract(vUv.x - uCloudShiftU + 0.004), clamp(vUv.y - 0.002, 0.0, 1.0));
        float cloudShadow = 1.0 - texture2D(uClouds, cloudUv).a * 0.34 * dayWrap;

        // Specular sun glint on glossy oceans
        vec3 H = normalize(L + V);
        float spec = pow(max(0.0, dot(N, H)), 46.0) * gloss * smoothstep(-0.02, 0.16, sunDotMacro);

        vec3 sunColor = vec3(1.0, 0.96, 0.90) * 2.45;
        vec3 ambient = albedo * vec3(0.04, 0.075, 0.14);
        vec3 diffuse = albedo * sunColor * ndotl * cloudShadow;
        vec3 specular = vec3(1.0, 0.94, 0.84) * spec * 1.15 * cloudShadow;

        // Subtle golden night-side city lights on shadowed hemisphere
        float nightMask = smoothstep(0.08, -0.22, sunDotMacro);
        vec3 nightGlow = vec3(1.0, 0.66, 0.26) * cityLights * nightMask * 1.35;

        // Faint blue atmospheric limb scatter blended on lit surface
        float fresnel = pow(1.0 - max(0.0, dot(Nbase, V)), 3.2);
        vec3 limbTint = vec3(0.24, 0.66, 1.0) * fresnel * smoothstep(-0.18, 0.42, sunDotMacro) * 0.42;

        vec3 color = ambient + diffuse + specular + nightGlow + limbTint;
        gl_FragColor = vec4(color, 1.0);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const planetMesh = new THREE.Mesh(new THREE.SphereGeometry(planetRadius, 48, 36), planetMat);
  planetGroup.add(planetMesh);

  // Volumetric cloud layer (40x28 segments) with warm sunset tint at terminator
  const cloudMat = new THREE.ShaderMaterial({
    uniforms: {
      uClouds: { value: bakedMaps.cloudTex },
      uSunDir: { value: worldSunDir.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uClouds;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vec4 tex = texture2D(uClouds, vUv);
        if (tex.a < 0.01) discard;

        vec3 N = normalize(vWorldNormal);
        float sunDot = dot(N, normalize(uSunDir));
        float lit = smoothstep(-0.22, 0.45, sunDot);
        float sunset = exp(-pow((sunDot + 0.02) * 5.2, 2.0));

        vec3 dayCol = vec3(0.95, 0.97, 1.0) * (0.04 + 1.55 * lit);
        vec3 sunsetCol = vec3(1.0, 0.56, 0.28) * 0.95;
        vec3 col = mix(dayCol, sunsetCol, sunset * 0.55);

        gl_FragColor = vec4(col, tex.a * (0.28 + 0.72 * lit));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  const cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(planetRadius * 1.011, 40, 28), cloudMat);
  planetGroup.add(cloudMesh);

  // Rayleigh atmospheric scattering shell (36x24 segments; sunDir synced on alignToPlayer)
  const atmoFrontMat = new THREE.ShaderMaterial({
    uniforms: {
      sunDir: { value: worldSunDir.clone() },
      dayColor: { value: new THREE.Color('#4db8ff') },
      sunsetColor: { value: new THREE.Color('#ff8b42') },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform vec3 sunDir;
      uniform vec3 dayColor;
      uniform vec3 sunsetColor;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = max(0.0, dot(N, V));
        float fresnel = pow(1.0 - ndotv, 3.3);

        float sunDot = dot(N, normalize(sunDir));
        float dayMask = smoothstep(-0.26, 0.42, sunDot);
        float terminator = exp(-pow((sunDot + 0.03) * 5.0, 2.0)) * 0.75;

        vec3 scatter = mix(dayColor, sunsetColor, clamp(terminator, 0.0, 0.85));
        float alpha = fresnel * dayMask * 0.92;
        gl_FragColor = vec4(scatter, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const atmosphereFront = new THREE.Mesh(new THREE.SphereGeometry(planetRadius * 1.022, 36, 24), atmoFrontMat);
  planetGroup.add(atmosphereFront);

  // Outer soft atmosphere halo (BackSide, 36x24 segments)
  const atmoBackMat = new THREE.ShaderMaterial({
    uniforms: {
      sunDir: { value: worldSunDir.clone() },
      haloColor: { value: new THREE.Color('#38a8ff') },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform vec3 sunDir;
      uniform vec3 haloColor;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float rim = clamp(dot(-N, V), 0.0, 1.0);
        float glow = pow(clamp(rim / 0.38, 0.0, 1.0), 2.4) * 0.78;
        float sunMask = smoothstep(-0.22, 0.45, dot(N, normalize(sunDir)));
        gl_FragColor = vec4(haloColor, glow * sunMask);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const atmosphereBack = new THREE.Mesh(new THREE.SphereGeometry(planetRadius * 1.072, 36, 24), atmoBackMat);
  planetGroup.add(atmosphereBack);

  // Translucent planetary ring with analytic planet shadow projection
  const ringInner = planetRadius * 1.32;
  const ringOuter = planetRadius * 2.15;
  const ringGeo = new THREE.RingGeometry(ringInner, ringOuter, 72, 1);
  ringGeo.rotateX(-Math.PI / 2);

  const ringMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: worldSunDir.clone() },
      uPlanetCenter: { value: new THREE.Vector3() },
      uPlanetRadius: { value: planetRadius },
      uInnerRadius: { value: ringInner },
      uOuterRadius: { value: ringOuter },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uPlanetCenter;
      uniform float uPlanetRadius;
      uniform float uInnerRadius;
      uniform float uOuterRadius;

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;

      void main() {
        float dist = length(vLocalPos.xz);
        float r = clamp((dist - uInnerRadius) / max(0.001, uOuterRadius - uInnerRadius), 0.0, 1.0);

        // Soft inner/outer edge taper + multi-band dust divisions (Cassini-like gap)
        float edgeMask = smoothstep(0.0, 0.14, r) * smoothstep(1.0, 0.80, r);
        float cassiniGap = 1.0 - 0.78 * exp(-pow((r - 0.62) * 20.0, 2.0));
        float fineBands = 0.58
          + 0.24 * sin(r * 58.0)
          + 0.14 * cos(r * 135.0 + 1.3)
          + 0.08 * sin(r * 240.0);

        float density = clamp(edgeMask * cassiniGap * fineBands, 0.0, 1.0);
        if (density < 0.01) discard;

        // Analytic ray-sphere shadow cast by the planet onto the ring
        vec3 sunDir = normalize(uSunDir);
        vec3 rel = vWorldPos - uPlanetCenter;
        float proj = dot(rel, sunDir);
        float shadow = 1.0;
        if (proj < 0.0) {
          vec3 perp = rel - sunDir * proj;
          float d = length(perp);
          shadow = mix(0.07, 1.0, smoothstep(uPlanetRadius * 0.96, uPlanetRadius * 1.06, d));
        }

        vec3 innerTint = vec3(0.54, 0.78, 0.96);
        vec3 outerTint = vec3(0.86, 0.80, 0.72);
        vec3 col = mix(innerTint, outerTint, r) * shadow * 0.95;

        gl_FragColor = vec4(col, density * 0.42);
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  planetGroup.add(ringMesh);

  // Distant orbiting rocky moon (24x18 segments)
  const moonMesh = new THREE.Mesh(
    new THREE.SphereGeometry(2.05, 24, 18),
    new THREE.MeshStandardMaterial({
      map: bakedMaps.moonTex,
      roughness: 0.94,
      metalness: 0.02,
    })
  );
  moonMesh.position.set(-18.5, 8.8, -11.0);
  planetGroup.add(moonMesh);

  // =========================================================================
  // 3D Holographic Start Menu (centered in front of player in experienceRoot)
  // =========================================================================
  let menuBaseY = 1.48;
  const menuGroup = new THREE.Group();
  menuGroup.position.set(0, menuBaseY, -1.75);
  menuGroup.rotation.y = 0;
  experienceRoot.add(menuGroup);

  const panelMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1.75, 1.05),
    new THREE.MeshBasicMaterial({
      map: createStartPanelTexture(maxAniso),
      transparent: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthWrite: false,
    })
  );
  panelMesh.renderOrder = 10;
  menuGroup.add(panelMesh);

  const startBtnDefaultTex = createStartButtonTexture(maxAniso, false);
  const startBtnHoverTex = createStartButtonTexture(maxAniso, true);

  const btnFrontMat = new THREE.MeshBasicMaterial({
    map: startBtnDefaultTex,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });

  // Flat transparent rounded plane eliminates box-corner clipping and black rectangular artifacts
  const startButtonMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.96, 0.312),
    btnFrontMat
  );
  startButtonMesh.position.set(0, -0.09, 0.045);
  startButtonMesh.userData.isStartButton = true;
  startButtonMesh.renderOrder = 12;
  menuGroup.add(startButtonMesh);

  // Soft, smooth feathered elliptical halo behind Start Button on gaze/pointer hover
  const btnGlowMat = new THREE.MeshBasicMaterial({
    map: createPillGlowTexture(maxAniso),
    color: '#5ef2ff',
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const btnGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.50), btnGlowMat);
  btnGlowMesh.position.set(0, -0.09, 0.02);
  btnGlowMesh.renderOrder = 11;
  menuGroup.add(btnGlowMesh);

  let startHovered = false;
  let hoverBlend = 0;
  let spaceVisible = false;

  function setSpaceVisible(visible) {
    spaceVisible = Boolean(visible);
    skyDome.visible = spaceVisible;
    starfield.visible = spaceVisible;
    if (spaceVisible) {
      starMat.uniforms.uSurge.value = 1.0;
    } else {
      for (const c of cometPool) {
        c.active = false;
        c.group.visible = false;
        c.head.material.opacity = 0;
        c.tailMat.uniforms.uOpacity.value = 0;
      }
    }
  }

  // Scratch vectors to avoid per-frame allocations
  const _planetWorldPos = new THREE.Vector3();
  const _planetEmergePos = new THREE.Vector3();

  function syncPlanetRingUniforms() {
    planetGroup.getWorldPosition(_planetWorldPos);
    ringMat.uniforms.uPlanetCenter.value.copy(_planetWorldPos);
    ringMat.uniforms.uPlanetRadius.value = planetRadius * planetGroup.scale.x;
  }

  function syncSunUniforms(yaw) {
    worldSunDir.copy(baseSunDir).applyAxisAngle(UP_AXIS, yaw).normalize();
    planetMat.uniforms.uSunDir.value.copy(worldSunDir);
    cloudMat.uniforms.uSunDir.value.copy(worldSunDir);
    atmoFrontMat.uniforms.sunDir.value.copy(worldSunDir);
    atmoBackMat.uniforms.sunDir.value.copy(worldSunDir);
    ringMat.uniforms.uSunDir.value.copy(worldSunDir);
  }

  function alignToPlayer(playerPos, playerForward) {
    const px = playerPos ? playerPos.x : 0;
    const py = playerPos ? playerPos.y : 1.6;
    const pz = playerPos ? playerPos.z : 0;

    let fx = playerForward ? playerForward.x : 0;
    let fz = playerForward ? playerForward.z : -1;
    const lenSq = fx * fx + fz * fz;
    if (lenSq < 1e-6) {
      fx = 0;
      fz = -1;
    } else {
      const invLen = 1 / Math.sqrt(lenSq);
      fx *= invLen;
      fz *= invLen;
    }

    const yaw = Math.atan2(-fx, -fz);
    experienceRoot.position.set(px, 0, pz);
    experienceRoot.rotation.y = yaw;
    experienceRoot.updateMatrixWorld(true);

    // Keep warp tunnel vanishing point and menu comfortably aligned to user's eye height
    warpGroup.position.y = py;
    menuBaseY = Math.max(1.1, Math.min(2.05, py - 0.12));
    menuGroup.position.y = menuBaseY;

    syncSunUniforms(yaw);
    syncPlanetRingUniforms();
  }

  function setMenuVisible(visible) {
    menuGroup.visible = Boolean(visible);
    if (!visible) {
      setHoveredStart(false);
    }
  }

  function setHoveredStart(hovered) {
    const next = Boolean(hovered);
    if (next === startHovered) return;
    startHovered = next;
    btnFrontMat.map = startHovered ? startBtnHoverTex : startBtnDefaultTex;
    btnFrontMat.needsUpdate = true;
  }

  function updateHyperspace(progress, dt) {
    if (!spaceVisible) {
      setSpaceVisible(true);
    }
    warpGroup.visible = true;
    const t = Math.max(0, Math.min(1, progress));
    const bell = Math.sin(t * Math.PI);

    // Space rush-in surge (first 34% of jump): space, stars & warp tunnel rush from afar straight at the player
    const surgeT = Math.min(1, t / 0.34);
    const surgeAccel = surgeT < 0.5
      ? 2 * surgeT * surgeT
      : 1 - Math.pow(-2 * surgeT + 2, 2) / 2;

    starMat.uniforms.uSurge.value = surgeAccel;
    skyDome.position.set(0, 0, -85 * (1 - surgeAccel));
    skyDome.scale.setScalar(0.22 + 0.78 * surgeAccel);

    warpGroup.position.z = -68 * (1 - surgeAccel);
    warpGroup.scale.setScalar(0.16 + 0.84 * surgeAccel);

    const speed = 32 + bell * 145;
    warpTravel += speed * dt;

    warpRibbonMat.uniforms.uTravel.value = warpTravel;
    warpRibbonMat.uniforms.uStreakLen.value = 2.2 + bell * 17.5;
    warpRibbonMat.uniforms.uBell.value = Math.max(0.25, bell);
    warpRibbonMat.uniforms.uOpacity.value = Math.min(1.0, 0.38 + bell * 1.25);

    warpTunnelMat.uniforms.uScroll.value = warpTravel * 0.06;
    warpTunnelMat.uniforms.uOpacity.value = Math.max(0.12 * (1 - surgeT), Math.pow(bell, 1.35) * 0.42);

    // Smooth cinematic warp deceleration & arrival into orbit (t >= 0.65):
    // Planet begins far ahead in the vanishing point (-115m, small scale 0.08)
    // and zooms forward with smooth quartic deceleration, braking into low orbit!
    if (t >= 0.65) {
      planetGroup.visible = true;
      sunSprite.visible = true;
      const emergeT = (t - 0.65) / 0.35;
      const ease = 1 - Math.pow(1 - emergeT, 4);

      _planetEmergePos.set(
        planetTargetPos.x * (0.2 + 0.8 * ease),
        planetTargetPos.y * (0.2 + 0.8 * ease),
        -115.0 + (planetTargetPos.z - (-115.0)) * ease
      );
      planetGroup.position.copy(_planetEmergePos);
      planetGroup.scale.setScalar(0.08 + (1.0 - 0.08) * ease);
      syncPlanetRingUniforms();
    } else {
      planetGroup.visible = false;
      sunSprite.visible = false;
    }

    // Radiant arrival energy burst near exit from hyperspace (progress 0.72 -> 1.0)
    // Masks the warp transition and provides stunning arrival feedback as the planet drops into orbit
    if (t > 0.72) {
      const flashT = (t - 0.72) / 0.28;
      const flashBell = Math.sin(flashT * Math.PI);
      warpFlashMat.opacity = flashBell * 0.78;
      warpFlash.scale.setScalar(28 + flashBell * 28);
    } else {
      warpFlashMat.opacity = 0;
    }
  }

  function finishHyperspace() {
    setSpaceVisible(true);
    starMat.uniforms.uSurge.value = 1.0;
    skyDome.position.set(0, 0, 0);
    skyDome.scale.setScalar(1.0);
    warpGroup.position.z = 0;
    warpGroup.scale.setScalar(1.0);
    warpGroup.visible = false;
    warpFlashMat.opacity = 0;
    planetGroup.visible = true;
    sunSprite.visible = true;
    planetGroup.position.copy(planetTargetPos);
    planetGroup.scale.setScalar(1.0);
    syncPlanetRingUniforms();
  }

  function resetToMenu(playerPos, playerForward) {
    setSpaceVisible(false);
    starMat.uniforms.uSurge.value = 0.0;
    skyDome.position.set(0, 0, 0);
    skyDome.scale.setScalar(1.0);
    warpGroup.position.z = 0;
    warpGroup.scale.setScalar(1.0);
    warpGroup.visible = false;
    warpFlashMat.opacity = 0;
    warpTravel = 0;
    planetGroup.visible = false; // Planet remains hidden throughout initial menu mode
    sunSprite.visible = false;

    if (playerPos && playerForward) {
      alignToPlayer(playerPos, playerForward);
    } else {
      experienceRoot.position.set(0, 0, 0);
      experienceRoot.rotation.y = 0;
      experienceRoot.updateMatrixWorld(true);
      warpGroup.position.y = 1.6;
      menuBaseY = 1.48;
      menuGroup.position.set(0, menuBaseY, -1.75);
      syncSunUniforms(0);
      syncPlanetRingUniforms();
    }

    setHoveredStart(false);
    hoverBlend = 0;
    menuGroup.visible = true;
  }

  function update(dt, elapsed, phase) {
    if (spaceVisible) {
      skyDome.rotation.y = elapsed * 0.0025;
      starfield.rotation.y = elapsed * 0.004;
      starMat.uniforms.uTime.value = elapsed;
      starMat.uniforms.uPixelRatio.value = getPixelRatio();
    }

    if (menuGroup.visible) {
      menuGroup.position.y = menuBaseY + Math.sin(elapsed * 2.0) * 0.02;
      const targetHover = startHovered ? 1 : 0;
      hoverBlend += (targetHover - hoverBlend) * Math.min(1, dt * 10);

      const idlePulse = 1 + Math.sin(elapsed * 3.6) * 0.022;
      const scale = idlePulse + hoverBlend * 0.085;
      startButtonMesh.scale.setScalar(scale);
      startButtonMesh.position.z = 0.045 + hoverBlend * 0.028;

      btnGlowMesh.scale.setScalar(1.0 + hoverBlend * 0.09);
      btnGlowMat.opacity = 0.14 + hoverBlend * 0.36;
    }

    if (planetGroup.visible) {
      planetMesh.rotation.y += dt * 0.012;
      cloudMesh.rotation.y += dt * 0.019;
      moonMesh.rotation.y += dt * 0.025;
      planetMat.uniforms.uCloudShiftU.value = ((cloudMesh.rotation.y - planetMesh.rotation.y) / (Math.PI * 2)) % 1;
    }

    if (spaceVisible && phase !== 'hyperspace') {
      nextCometTimer -= dt;
      if (nextCometTimer <= 0) {
        spawnComet();
        nextCometTimer = 3.5 + Math.random() * 5.5;
      }
    }

    for (let i = 0; i < cometPool.length; i++) {
      const c = cometPool[i];
      if (!c.active) continue;

      c.age += dt;
      const t = c.age / c.duration;
      if (t >= 1) {
        c.active = false;
        c.group.visible = false;
        c.head.material.opacity = 0;
        c.tailMat.uniforms.uOpacity.value = 0;
        continue;
      }

      c.group.position.addScaledVector(c.velocity, dt);
      const envelope = Math.sin(t * Math.PI);
      const fade = Math.min(1, envelope * 2.2);
      c.head.material.opacity = fade;
      c.tailMat.uniforms.uOpacity.value = fade * 0.72;
    }

    if (phase === 'orbit') {
      warpGroup.visible = false;
    }
  }

  function setWarmupVisible(enabled) {
    if (enabled) {
      setSpaceVisible(true);
      warpGroup.visible = true;
      warpRibbonMat.uniforms.uOpacity.value = 0.01;
      warpTunnelMat.uniforms.uOpacity.value = 0.01;
      warpFlashMat.opacity = 0.01;

      planetGroup.visible = true;
      planetGroup.position.copy(planetTargetPos);
      planetGroup.scale.setScalar(1);
      syncPlanetRingUniforms();
      sunSprite.visible = true;

      // Pre-compile comet shader during loading warmup
      const c0 = cometPool[0];
      c0.group.position.set(0, 2, -20);
      c0.group.visible = true;
      c0.head.material.opacity = 0.01;
      c0.tailMat.uniforms.uOpacity.value = 0.01;
    } else {
      warpRibbonMat.uniforms.uOpacity.value = 0;
      warpTunnelMat.uniforms.uOpacity.value = 0;
      warpFlashMat.opacity = 0;
      for (const c of cometPool) {
        c.active = false;
        c.group.visible = false;
        c.head.material.opacity = 0;
        c.tailMat.uniforms.uOpacity.value = 0;
      }
      resetToMenu();
    }
  }

  // Initialize uniforms cleanly at startup
  syncSunUniforms(0);
  syncPlanetRingUniforms();

  return {
    experienceRoot,
    startButtonMesh,
    setMenuVisible,
    setSpaceVisible,
    alignToPlayer,
    updateHyperspace,
    finishHyperspace,
    resetToMenu,
    setWarmupVisible,
    setHoveredStart,
    update,
  };
}
