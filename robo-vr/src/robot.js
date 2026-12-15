import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const UI_FONT_FAMILY = "system-ui, -apple-system, 'Roboto', 'Segoe UI', sans-serif";

const MOOD_COLORS = {
  idle: new THREE.Color('#00f0ff'),
  happy: new THREE.Color('#4dff9f'),
  listening: new THREE.Color('#80fbff'),
  thinking: new THREE.Color('#b884ff'),
  speaking: new THREE.Color('#38f6ff'),
  error: new THREE.Color('#ff5a6e'),
};

const BATTERY_COLORS = {
  idle: new THREE.Color('#1f7bff'),
  happy: new THREE.Color('#3dff9a'),
  listening: new THREE.Color('#5ef6ff'),
  thinking: new THREE.Color('#ffad3b'),
  speaking: new THREE.Color('#28d8ff'),
  error: new THREE.Color('#ff4d5e'),
};

function createRadialGlowTexture(innerRgba, midRgba, outerRgba) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  grad.addColorStop(0.0, innerRgba);
  grad.addColorStop(0.35, midRgba);
  grad.addColorStop(1.0, outerRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function ensureFallbackEnvMap(scene, renderer) {
  if (!renderer || scene.environment) return;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#071226');

  const disposables = [];
  const addCard = (geo, color, pos) => {
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pos);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
    disposables.push(geo, mat);
  };

  addCard(new THREE.CircleGeometry(3.5, 16), new THREE.Color('#fff5e0').multiplyScalar(4.0), new THREE.Vector3(-12, 7, 10));
  addCard(new THREE.PlaneGeometry(18, 12), new THREE.Color('#2ca8ff').multiplyScalar(1.8), new THREE.Vector3(6, -5, -12));
  addCard(new THREE.PlaneGeometry(14, 8), new THREE.Color('#7be8ff').multiplyScalar(1.1), new THREE.Vector3(10, 8, 6));

  const envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;

  disposables.forEach((d) => d.dispose());
  pmrem.dispose();
}

function flipGeometryWinding(geom) {
  if (geom.index) {
    const arr = geom.index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    geom.index.needsUpdate = true;
  } else {
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    for (let i = 0; i < pos.count; i += 3) {
      const i1 = i + 1;
      const i2 = i + 2;
      const px = pos.getX(i1), py = pos.getY(i1), pz = pos.getZ(i1);
      pos.setXYZ(i1, pos.getX(i2), pos.getY(i2), pos.getZ(i2));
      pos.setXYZ(i2, px, py, pz);
      if (norm) {
        const nx = norm.getX(i1), ny = norm.getY(i1), nz = norm.getZ(i1);
        norm.setXYZ(i1, norm.getX(i2), norm.getY(i2), norm.getZ(i2));
        norm.setXYZ(i2, nx, ny, nz);
      }
    }
    pos.needsUpdate = true;
    if (norm) norm.needsUpdate = true;
  }
}

function prepareCleanGeometry(sourceGeom, matrixWorld) {
  const geom = sourceGeom.clone();

  // Strip unused attributes (e.g. TEXCOORD_0 missing on 4 meshes, 0 textures in GLB)
  // so BufferGeometryUtils.mergeGeometries receives uniform position+normal attributes
  for (const attrName of Object.keys(geom.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal') {
      geom.deleteAttribute(attrName);
    }
  }

  if (!geom.attributes.normal) {
    geom.computeVertexNormals();
  }

  const det = matrixWorld.determinant();
  geom.applyMatrix4(matrixWorld);
  if (det < 0) {
    flipGeometryWinding(geom);
  }

  return geom;
}

export class RobotCompanion {
  constructor(scene, audio, renderer = null) {
    this.scene = scene;
    this.audio = audio;
    this.renderer = renderer;
    this.experienceRoot = null;

    this.maxAniso = renderer?.capabilities?.getMaxAnisotropy
      ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
      : 4;

    this.root = new THREE.Group();
    this.root.visible = false;
    this.scene.add(this.root);

    this.bodyPivot = new THREE.Group();
    this.root.add(this.bodyPivot);

    this.hitbox = new THREE.Mesh(
      new THREE.SphereGeometry(0.58, 14, 10),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    this.hitbox.userData.isRobot = true;
    this.root.add(this.hitbox);

    this.eyeMaterials = [];
    this.batteryMaterials = [];
    this.eyeMeshes = [];

    this.mood = 'idle';
    this.baseMood = 'idle';
    this.isHovered = false;
    this.hoverBlend = 0;

    this.velocity = new THREE.Vector3();
    this.happyTimer = 0;
    this.errorShakeTimer = 0;
    this.spinRemaining = 0;
    this.bobPhase = 0;
    this.bankAngle = 0;
    this.greetPlayed = false;

    this.blinkTimer = 3.2 + Math.random() * 2.5;
    this.blinkProgress = -1;

    this.introShowing = false;
    this.useDialogPanel = false;
    this.onIntroComplete = null;
    this.onDialogMessage = null;

    this.eyeLight = new THREE.PointLight('#00e5ff', 1.25, 3.6);
    this.eyeLight.position.set(0, 0.1, 0.45);
    this.bodyPivot.add(this.eyeLight);

    // Subtle additive eye halo & under-chassis hover thruster glow
    const glowTex = createRadialGlowTexture(
      'rgba(255, 255, 255, 0.95)',
      'rgba(80, 235, 255, 0.45)',
      'rgba(0, 180, 255, 0.0)'
    );

    this.eyeHaloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: MOOD_COLORS.idle.clone(),
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.eyeHalo = new THREE.Sprite(this.eyeHaloMat);
    this.eyeHalo.position.set(0, 0.16, 0.34);
    this.eyeHalo.scale.set(0.52, 0.28, 1);
    this.bodyPivot.add(this.eyeHalo);

    this.thrusterMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color('#38e8ff'),
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.thrusterHalo = new THREE.Sprite(this.thrusterMat);
    this.thrusterHalo.position.set(0, -0.52, 0);
    this.thrusterHalo.scale.set(0.58, 0.24, 1);
    this.bodyPivot.add(this.thrusterHalo);

    // Pre-allocated scratch vectors/matrices/quaternions (zero per-frame allocations)
    this._upAxis = new THREE.Vector3(0, 1, 0);
    this._vPlayerLocal = new THREE.Vector3();
    this._vForwardLocal = new THREE.Vector3();
    this._vRight = new THREE.Vector3();
    this._vDesired = new THREE.Vector3();
    this._vToRobot = new THREE.Vector3();
    this._vAccel = new THREE.Vector3();
    this._vLookTarget = new THREE.Vector3();
    this._vSpeechPos = new THREE.Vector3();
    this._vRobotRight = new THREE.Vector3();
    this._vTemp = new THREE.Vector3();
    this._mLook = new THREE.Matrix4();
    this._qTarget = new THREE.Quaternion();
    this._qInvExp = new THREE.Quaternion();
    this._qRootInv = new THREE.Quaternion();

    // Fallback world-space lazy-follow anchor
    this._worldFollowDir = new THREE.Vector3(0, 0, -1);

    this._createSpeechBubble();
  }

  setExperienceRoot(rootGroup) {
    const targetParent = rootGroup || this.scene;
    if (this.root.parent !== targetParent) {
      targetParent.add(this.root);
    }
    this.experienceRoot = rootGroup || null;
  }

  async load(url = './robo_v1.glb', onProgress = null) {
    ensureFallbackEnvMap(this.scene, this.renderer);

    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(url, resolve, onProgress, reject);
    });

    const model = gltf.scene;
    const rawBox = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    rawBox.getSize(size);
    rawBox.getCenter(center);

    const targetHeight = 1.05;
    const scale = targetHeight / Math.max(size.y, 0.001);

    const normalizePivot = new THREE.Group();
    model.position.copy(center).multiplyScalar(-scale);
    model.scale.setScalar(scale);
    normalizePivot.add(model);

    // Original model eyes face -X; +90 deg around Y points them to +Z (lookAt forward)
    normalizePivot.rotation.y = Math.PI / 2;
    normalizePivot.updateMatrixWorld(true);

    // Group static geometries by material (reducing 206 meshes -> ~16 draw calls)
    // while keeping 'eyes' meshes separate for in-place procedural blinking
    const materialBuckets = new Map();
    const fallbackUnmerged = [];
    const tunedMaterials = new Set();

    const tuneMaterial = (mat) => {
      if (!mat || tunedMaterials.has(mat)) return;
      tunedMaterials.add(mat);

      const name = (mat.name || '').toLowerCase();
      if (name === 'eyes') {
        mat.emissive = MOOD_COLORS.idle.clone();
        mat.emissiveIntensity = 2.0;
        mat.roughness = 0.16;
        mat.metalness = 0.1;
        mat.side = THREE.FrontSide;
        if (!this.eyeMaterials.includes(mat)) this.eyeMaterials.push(mat);
      } else if (name === 'battery') {
        mat.emissive = BATTERY_COLORS.idle.clone();
        mat.emissiveIntensity = 1.55;
        mat.roughness = 0.24;
        mat.metalness = 0.2;
        mat.side = THREE.FrontSide;
        if (!this.batteryMaterials.includes(mat)) this.batteryMaterials.push(mat);
      } else if (name.includes('steel') || name === 'bolts') {
        mat.metalness = 0.78;
        mat.roughness = 0.32;
        mat.envMapIntensity = 1.25;
        mat.side = THREE.FrontSide;
      } else if (name.includes('wire')) {
        mat.metalness = 0.18;
        mat.roughness = 0.52;
        mat.envMapIntensity = 0.9;
      } else if (name === 'collar' || name === 'bone' || name === '01_-_default') {
        mat.metalness = 0.35;
        mat.roughness = 0.42;
        mat.envMapIntensity = 1.0;
        mat.side = THREE.FrontSide;
      }
      mat.needsUpdate = true;
    };

    const eyeBox = new THREE.Box3();
    const eyeCenter = new THREE.Vector3();
    const allEyesCenter = new THREE.Vector3();
    let eyeCount = 0;

    model.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat) return;

      tuneMaterial(mat);
      const matName = (mat.name || '').toLowerCase();
      const bakedGeo = prepareCleanGeometry(obj.geometry, obj.matrixWorld);

      if (matName === 'eyes') {
        // Re-center each eye geometry around its own bounding center so scale.y blinks cleanly
        bakedGeo.computeBoundingBox();
        eyeBox.copy(bakedGeo.boundingBox);
        eyeBox.getCenter(eyeCenter);
        bakedGeo.translate(-eyeCenter.x, -eyeCenter.y, -eyeCenter.z);

        const eyeMesh = new THREE.Mesh(bakedGeo, mat);
        eyeMesh.position.copy(eyeCenter);
        eyeMesh.userData.isRobot = true;
        this.bodyPivot.add(eyeMesh);
        this.eyeMeshes.push(eyeMesh);

        allEyesCenter.add(eyeCenter);
        eyeCount++;
        return;
      }

      if (!materialBuckets.has(mat)) {
        materialBuckets.set(mat, []);
      }
      materialBuckets.get(mat).push(bakedGeo);
    });

    if (eyeCount > 0) {
      allEyesCenter.multiplyScalar(1 / eyeCount);
      this.eyeHalo.position.set(allEyesCenter.x, allEyesCenter.y, allEyesCenter.z + 0.08);
      this.eyeLight.position.set(allEyesCenter.x, allEyesCenter.y, allEyesCenter.z + 0.25);
    }

    const mergedRoot = new THREE.Group();
    for (const [mat, geoms] of materialBuckets.entries()) {
      if (geoms.length === 1) {
        const single = new THREE.Mesh(geoms[0], mat);
        single.userData.isRobot = true;
        mergedRoot.add(single);
        continue;
      }

      // Ensure uniform indexing across bucket before merging
      const hasIndexed = geoms.some((g) => g.index !== null);
      const hasNonIndexed = geoms.some((g) => g.index === null);
      const normalizedGeoms =
        hasIndexed && hasNonIndexed
          ? geoms.map((g) => (g.index ? g.toNonIndexed() : g))
          : geoms;

      const merged = mergeGeometries(normalizedGeoms, false);
      if (merged) {
        normalizedGeoms.forEach((g) => g.dispose());
        if (normalizedGeoms !== geoms) geoms.forEach((g) => g.dispose());
        const mesh = new THREE.Mesh(merged, mat);
        mesh.userData.isRobot = true;
        mergedRoot.add(mesh);
      } else {
        for (const g of geoms) {
          const fallbackMesh = new THREE.Mesh(g, mat);
          fallbackMesh.userData.isRobot = true;
          fallbackUnmerged.push(fallbackMesh);
        }
      }
    }

    for (const m of fallbackUnmerged) {
      mergedRoot.add(m);
    }

    this.bodyPivot.add(mergedRoot);

    // Dispose original unmerged GLB geometries to free GPU/RAM immediately
    model.traverse((obj) => {
      if (obj.isMesh && obj.geometry) {
        obj.geometry.dispose();
      }
    });

    return this;
  }

  _createSpeechBubble() {
    this.speechGroup = new THREE.Group();
    this.speechGroup.position.set(0, 0.74, 0);
    this.speechGroup.visible = false;
    this.root.add(this.speechGroup);

    this.speechCanvas = document.createElement('canvas');
    this.speechCanvas.width = 1024;
    this.speechCanvas.height = 410;
    this.speechCtx = this.speechCanvas.getContext('2d');

    this.speechTex = new THREE.CanvasTexture(this.speechCanvas);
    this.speechTex.colorSpace = THREE.SRGBColorSpace;
    this.speechTex.anisotropy = this.maxAniso;

    this.speechPanelMat = new THREE.MeshBasicMaterial({
      map: this.speechTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });

    this.speechPanelMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 0.62), this.speechPanelMat);
    this.speechPanelMesh.renderOrder = 12;
    this.speechGroup.add(this.speechPanelMesh);

    // Separate GPU-scaled progress bar (eliminates 25x/s canvas redraws & GPU texture uploads)
    const barW = 1.32;
    const barH = 0.032;
    const barY = -0.22;

    this.progressTrackMat = new THREE.MeshBasicMaterial({
      color: '#133256',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    });
    this.progressTrack = new THREE.Mesh(new THREE.PlaneGeometry(barW, barH), this.progressTrackMat);
    this.progressTrack.position.set(0, barY, 0.004);
    this.progressTrack.renderOrder = 13;
    this.speechGroup.add(this.progressTrack);

    const fillGeo = new THREE.PlaneGeometry(barW, barH);
    fillGeo.translate(barW * 0.5, 0, 0); // anchor left edge at x = 0 so scale.x shrinks smoothly
    this.progressFillMat = new THREE.MeshBasicMaterial({
      color: '#46f5c8',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    });
    this.progressFill = new THREE.Mesh(fillGeo, this.progressFillMat);
    this.progressFill.position.set(-barW * 0.5, barY, 0.006);
    this.progressFill.renderOrder = 14;
    this.speechGroup.add(this.progressFill);

    this.speechText = '';
    this.speechDuration = 3.0;
    this.speechTimer = 0;
    this.pendingMessage = null;
  }

  _wrapText(ctx, text, maxWidth) {
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
      }

      // Safely break overly long words/URLs that exceed maxWidth
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  _drawRoundedRect(ctx, x, y, w, h, r) {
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

  _renderSpeechBubble() {
    const ctx = this.speechCtx;
    const W = this.speechCanvas.width;
    const H = this.speechCanvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = 'rgba(4, 12, 26, 0.95)';
    ctx.strokeStyle = '#4de8ff';
    ctx.lineWidth = 6;
    this._drawRoundedRect(ctx, 16, 14, W - 32, H - 28, 32);
    ctx.fill();
    ctx.stroke();

    // High-legibility Cardboard VR typography: bold 54px white text
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 54px ${UI_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lines = this._wrapText(ctx, this.speechText, W - 110).slice(0, 4);
    const lineHeight = 66;
    const textCenterY = lines.length >= 3 ? 168 : 178;
    const startY = textCenterY - ((lines.length - 1) * lineHeight) / 2;

    lines.forEach((line, idx) => {
      ctx.fillText(line, W / 2, startY + idx * lineHeight);
    });

    this.speechTex.needsUpdate = true;
  }

  _setSpeechOpacity(opacity) {
    this.speechPanelMat.opacity = opacity;
    this.progressTrackMat.opacity = opacity * 0.9;
    this.progressFillMat.opacity = opacity;
    this.speechGroup.visible = opacity > 0.005;
  }

  _toLocalPose(playerPos, playerForward) {
    if (this.experienceRoot) {
      this._vPlayerLocal.copy(playerPos);
      this.experienceRoot.worldToLocal(this._vPlayerLocal);

      this.experienceRoot.getWorldQuaternion(this._qInvExp).invert();
      this._vForwardLocal.copy(playerForward).applyQuaternion(this._qInvExp);
      this._vForwardLocal.y = 0;
      if (this._vForwardLocal.lengthSq() < 1e-5) {
        this._vForwardLocal.set(0, 0, -1);
      } else {
        this._vForwardLocal.normalize();
      }
    } else {
      this._vPlayerLocal.copy(playerPos);
      this._vForwardLocal.copy(playerForward);
      this._vForwardLocal.y = 0;
      if (this._vForwardLocal.lengthSq() < 1e-5) {
        this._vForwardLocal.set(0, 0, -1);
      } else {
        this._vForwardLocal.normalize();
      }
    }
  }

  showMessage(text, duration = 3.2, isIntro = false) {
    this.pendingMessage = null;
    if (this.useDialogPanel && !isIntro) {
      this.onDialogMessage?.(text);
      return;
    }

    this.introShowing = isIntro;
    this.speechText = String(text);
    this.speechDuration = Math.max(0.5, duration);
    this.speechTimer = this.speechDuration;
    this._renderSpeechBubble();
    this.progressFill.scale.x = 1;
    this._setSpeechOpacity(1);
  }

  setMood(mood) {
    const valid = MOOD_COLORS[mood] ? mood : 'idle';
    if (valid === 'happy') {
      this.happyTimer = Math.max(this.happyTimer, 1.4);
      this.mood = 'happy';
      return;
    }
    this.baseMood = valid;
    if (valid === 'error') {
      this.errorShakeTimer = 0.65;
    }
    if (this.happyTimer <= 0) {
      this.mood = valid;
    }
  }

  setHovered(hovered) {
    this.isHovered = Boolean(hovered);
  }

  getWorldPosition(targetVec3 = new THREE.Vector3()) {
    this.root.getWorldPosition(targetVec3);
    return targetVec3;
  }

  /**
   * Spawns the robot behind-right of the player upon arriving in planet orbit,
   * then smoothly glides into its front-right orbital home position.
   */
  arriveFromBehind(playerPos, playerForward) {
    this._toLocalPose(playerPos, playerForward);
    this._worldFollowDir.copy(this._vForwardLocal);

    if (this.experienceRoot) {
      const startY = THREE.MathUtils.clamp(this._vPlayerLocal.y - 0.22, 1.05, 1.75);
      this.root.position.set(this._vPlayerLocal.x + 1.35, startY, this._vPlayerLocal.z + 2.85);
    } else {
      this._vRight.crossVectors(this._vForwardLocal, this._upAxis).normalize();
      this.root.position
        .copy(this._vPlayerLocal)
        .addScaledVector(this._vForwardLocal, -3.2)
        .addScaledVector(this._vRight, 1.3);
      this.root.position.y = 1.38;
    }

    this._vLookTarget.set(this._vPlayerLocal.x, this.root.position.y, this._vPlayerLocal.z);
    this._mLook.lookAt(this._vLookTarget, this.root.position, this._upAxis);
    this.root.quaternion.setFromRotationMatrix(this._mLook);

    this.velocity.set(0, 0, 0);
    this.bankAngle = 0;
    this.greetPlayed = false;
    this.speechTimer = 0;
    this._setSpeechOpacity(0);
    this.introShowing = false;
    this.useDialogPanel = true;
    this.mood = 'idle';
    this.baseMood = 'idle';
    this.root.visible = true;

    this.pendingMessage = null;
  }

  reset() {
    this.root.visible = false;
    this.velocity.set(0, 0, 0);
    this.happyTimer = 0;
    this.errorShakeTimer = 0;
    this.spinRemaining = 0;
    this.bankAngle = 0;
    this.greetPlayed = false;
    this.isHovered = false;
    this.hoverBlend = 0;
    this.speechTimer = 0;
    this.pendingMessage = null;
    this.introShowing = false;
    this.useDialogPanel = false;
    this.mood = 'idle';
    this.baseMood = 'idle';

    // Complete visual state restoration (prevents glitches on mid-spin/happy return to menu)
    this.bodyPivot.position.set(0, 0, 0);
    this.bodyPivot.rotation.set(0, 0, 0);
    this.bodyPivot.scale.setScalar(1);

    for (const eye of this.eyeMeshes) {
      eye.scale.setScalar(1);
    }
    for (const mat of this.eyeMaterials) {
      mat.emissive.copy(MOOD_COLORS.idle);
      mat.emissiveIntensity = 2.0;
    }
    for (const mat of this.batteryMaterials) {
      mat.emissive.copy(BATTERY_COLORS.idle);
      mat.emissiveIntensity = 1.55;
    }
    this.eyeLight.color.copy(MOOD_COLORS.idle);
    this.eyeLight.intensity = 1.25;
    this.eyeHaloMat.color.copy(MOOD_COLORS.idle);
    this.eyeHaloMat.opacity = 0.34;
    this.thrusterMat.opacity = 0.45;

    this._setSpeechOpacity(0);
    this.audio.setHoverSpeed(0, false);
  }

  reactHappy(source = 'touch') {
    if (!this.root.visible || this.happyTimer > 0.35) return false;
    this.happyTimer = 1.6;
    this.spinRemaining = Math.PI * 2;
    this.mood = 'happy';

    if (this.useDialogPanel) {
      const lines =
        source === 'pet'
          ? ['Bip-bop! Adorei!', 'Modo feliz ativado!', 'Estou aqui com você!']
          : ['Olá, viajante!', 'Que vista incrível!', 'Sistemas a 100%!'];
      this.showMessage(lines[Math.floor(Math.random() * lines.length)]);
    }
    this.audio.playChirp('happy');
    return true;
  }

  update(dt, elapsed, playerPos, playerForward) {
    if (!this.root.visible) {
      this.audio.setHoverSpeed(0, false);
      return;
    }

    this._toLocalPose(playerPos, playerForward);
    this.bobPhase += dt * 2.4;

    if (this.happyTimer > 0) {
      this.happyTimer = Math.max(0, this.happyTimer - dt);
      if (this.happyTimer === 0) {
        this.mood = this.baseMood;
      }
    }

    if (this.errorShakeTimer > 0) {
      this.errorShakeTimer = Math.max(0, this.errorShakeTimer - dt);
    }

    // Speech bubble countdown (zero canvas redraws — GPU-scaled PlaneGeometry progress bar!)
    if (this.speechTimer > 0) {
      this.speechTimer = Math.max(0, this.speechTimer - dt);
      const ratio = this.speechDuration > 0 ? Math.max(0, Math.min(1, this.speechTimer / this.speechDuration)) : 0;
      this.progressFill.scale.x = Math.max(0.0001, ratio);
      const opacity = Math.min(1, this.speechTimer / 0.55);
      this._setSpeechOpacity(opacity);

      if (this.speechTimer === 0 && this.introShowing) {
        this.introShowing = false;
        this.useDialogPanel = true;
        this._setSpeechOpacity(0);
        this.onIntroComplete?.();
      }
    }

    // Hover smoothing
    const hoverTarget = this.isHovered ? 1 : 0;
    this.hoverBlend += (hoverTarget - this.hoverBlend) * Math.min(1, dt * 8);

    // Compute desired anchor position (stage-anchored in experienceRoot with ±25 deg gaze deadzone)
    const attentivePull = (this.mood === 'listening' ? 0.12 : 0) + this.hoverBlend * 0.08;

    if (this.experienceRoot) {
      // Intro hovers centered-right so the 7s bubble stays inside Cardboard sweet spot;
      // Orbit docks cleanly right of DialogPanel (-0.48, 1.50, -1.78)
      const homeX = this.useDialogPanel ? 0.66 : 0.28;
      const homeY = THREE.MathUtils.clamp(
        this._vPlayerLocal.y - (this.useDialogPanel ? 0.28 : 0.36),
        1.0,
        1.75
      );
      const homeZ = this.useDialogPanel ? -1.84 : -1.78;

      const gazeYaw = Math.atan2(-this._vForwardLocal.x, -this._vForwardLocal.z);
      const deadzone = 0.436; // ±25 deg
      let excessYaw = 0;
      if (gazeYaw > deadzone) excessYaw = gazeYaw - deadzone;
      else if (gazeYaw < -deadzone) excessYaw = gazeYaw + deadzone;
      excessYaw = THREE.MathUtils.clamp(excessYaw, -0.55, 0.55);

      const shiftX = -Math.sin(excessYaw) * 0.34;
      const desiredX = this.useDialogPanel ? Math.max(0.46, homeX + shiftX) : homeX + shiftX;
      this._vDesired.set(desiredX, homeY, homeZ + attentivePull);
    } else {
      // Standalone world-space fallback with ±25 deg lazy-follow deadzone
      const dot = THREE.MathUtils.clamp(this._worldFollowDir.dot(this._vForwardLocal), -1, 1);
      if (Math.acos(dot) > 0.436) {
        this._worldFollowDir.lerp(this._vForwardLocal, Math.min(1, dt * 2.2)).normalize();
      }
      this._vRight.crossVectors(this._worldFollowDir, this._upAxis).normalize();
      const rightOff = this.useDialogPanel ? 0.64 : 0.26;
      const dist = 1.85 - attentivePull;
      this._vDesired
        .copy(this._vPlayerLocal)
        .addScaledVector(this._worldFollowDir, dist)
        .addScaledVector(this._vRight, rightOff);
      this._vDesired.y = this.useDialogPanel ? 1.32 : 1.24;
    }

    // Play arrival greeting chirp once robot glides into player's front hemisphere
    if (!this.greetPlayed) {
      const inFront = this.experienceRoot
        ? this.root.position.z < -0.25
        : this._vTemp.copy(this.root.position).sub(this._vPlayerLocal).dot(this._vForwardLocal) > 0.25;
      if (inFront) {
        this.greetPlayed = true;
        this.audio?.playChirp('greet');
        this.setMood('speaking');
        setTimeout(() => {
          if (this.mood === 'speaking') {
            this.setMood('idle');
          }
        }, 2800);
      }
    }

    // Personal-space pushback so the robot sweeps around instead of clipping through the player
    this._vToRobot.copy(this.root.position).sub(this._vPlayerLocal);
    const flatDist = Math.hypot(this._vToRobot.x, this._vToRobot.z);
    if (flatDist < 1.1 && flatDist > 0.001) {
      const push = (1.1 - flatDist) * 2.4;
      this._vDesired.x += (this._vToRobot.x / flatDist) * push;
      this._vDesired.z += (this._vToRobot.z / flatDist) * push;
    }

    // Smooth spring-damper movement
    const stiffness = 3.8;
    const damping = 3.4;
    this._vAccel.copy(this._vDesired).sub(this.root.position).multiplyScalar(stiffness);
    this.velocity.addScaledVector(this._vAccel, dt);
    this.velocity.multiplyScalar(Math.exp(-damping * dt));
    this.root.position.addScaledVector(this.velocity, dt);

    const speed = this.velocity.length();
    this.audio.setHoverSpeed(speed, true);

    // Smoothly turn to look at the player with gentle vertical pitch toward eye level
    const targetEyeY = THREE.MathUtils.clamp(
      this._vPlayerLocal.y,
      this.root.position.y - 0.35,
      this.root.position.y + 0.42
    );
    this._vLookTarget.set(this._vPlayerLocal.x, targetEyeY, this._vPlayerLocal.z);
    if (this._vLookTarget.distanceToSquared(this.root.position) > 0.002) {
      this._mLook.lookAt(this._vLookTarget, this.root.position, this._upAxis);
      this._qTarget.setFromRotationMatrix(this._mLook);
      this.root.quaternion.slerp(this._qTarget, Math.min(1, dt * 4.8));
    }

    // Billboard speech bubble cleanly toward player's eyes (zero allocations)
    if (this.speechGroup.visible) {
      this._vSpeechPos.copy(this.root.position);
      this._vSpeechPos.y += this.speechGroup.position.y;
      this._mLook.lookAt(this._vPlayerLocal, this._vSpeechPos, this._upAxis);
      this._qTarget.setFromRotationMatrix(this._mLook);
      this._qRootInv.copy(this.root.quaternion).invert();
      this.speechGroup.quaternion.copy(this._qRootInv).multiply(this._qTarget);
    }

    // Hover bob, forward tilt, lateral banking, mood motion, and joyful spin
    const bounce = this.happyTimer > 0 ? Math.abs(Math.sin(elapsed * 10)) * 0.12 : 0;
    const thinkFloat = this.mood === 'thinking' ? Math.sin(elapsed * 3.8) * 0.035 : 0;
    this.bodyPivot.position.y = Math.sin(this.bobPhase) * 0.062 + bounce + thinkFloat;

    const speakNod = this.mood === 'speaking' ? Math.sin(elapsed * 6.5) * 0.065 : 0;
    const targetPitchX = THREE.MathUtils.clamp(speed * 0.07, 0, 0.22) + speakNod + this.hoverBlend * 0.04;
    this.bodyPivot.rotation.x = THREE.MathUtils.lerp(this.bodyPivot.rotation.x, targetPitchX, Math.min(1, dt * 8));

    // Lateral banking based on velocity along robot's local right axis + expressive mood head tilt
    this._vRobotRight.set(1, 0, 0).applyQuaternion(this.root.quaternion);
    const lateralSpeed = this.velocity.dot(this._vRobotRight);
    let moodTiltZ = 0;
    if (this.mood === 'listening') moodTiltZ = 0.13;
    else if (this.mood === 'thinking') moodTiltZ = Math.sin(elapsed * 2.2) * 0.11;
    else if (this.isHovered) moodTiltZ = -0.075;
    else moodTiltZ = Math.sin(elapsed * 0.85) * 0.025;

    const targetBank = THREE.MathUtils.clamp(-lateralSpeed * 0.16, -0.26, 0.26) + moodTiltZ;
    this.bankAngle = THREE.MathUtils.lerp(this.bankAngle, targetBank, Math.min(1, dt * 7));
    this.bodyPivot.rotation.z = this.bankAngle;

    if (this.spinRemaining > 0) {
      const step = Math.min(this.spinRemaining, dt * 10.5);
      this.bodyPivot.rotation.y += step;
      this.spinRemaining -= step;
    } else if (this.errorShakeTimer > 0) {
      this.bodyPivot.rotation.y = Math.sin(this.errorShakeTimer * 28) * 0.24 * (this.errorShakeTimer / 0.65);
    } else {
      this.bodyPivot.rotation.y = THREE.MathUtils.lerp(this.bodyPivot.rotation.y, 0, Math.min(1, dt * 6));
    }

    const scalePop = 1.0 + this.hoverBlend * 0.038;
    this.bodyPivot.scale.setScalar(scalePop);

    // Periodic natural eye blink (scales individual eye meshes vertically in place)
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && this.blinkProgress < 0) {
      this.blinkProgress = 0;
      this.blinkTimer = 3.6 + Math.random() * 2.8;
    }
    let blinkScaleY = 1.0;
    if (this.blinkProgress >= 0) {
      this.blinkProgress += dt / 0.14;
      if (this.blinkProgress >= 1) {
        this.blinkProgress = -1;
        blinkScaleY = 1.0;
      } else {
        blinkScaleY = 1.0 - 0.92 * Math.sin(this.blinkProgress * Math.PI);
      }
    }
    for (const eye of this.eyeMeshes) {
      eye.scale.y = blinkScaleY;
    }

    // Expressive Eye, Battery, Eye-Light, Eye-Halo & Thruster Glow animation
    const targetEyeColor = MOOD_COLORS[this.mood] || MOOD_COLORS.idle;
    const targetBatColor = BATTERY_COLORS[this.mood] || BATTERY_COLORS.idle;

    let eyePulse = 1.7 + Math.sin(elapsed * 4.0) * 0.35;
    let batPulse = 1.45 + Math.sin(elapsed * 2.6 + 1.2) * 0.35;

    if (this.mood === 'happy') {
      eyePulse = 2.0 + Math.sin(elapsed * 12.0) * 0.5;
      batPulse = 1.85 + Math.cos(elapsed * 12.0) * 0.45;
    } else if (this.mood === 'listening') {
      eyePulse = 2.15 + Math.sin(elapsed * 6.0) * 0.3;
      batPulse = 1.85 + Math.sin(elapsed * 6.0) * 0.35;
    } else if (this.mood === 'thinking') {
      eyePulse = 1.85 + Math.sin(elapsed * 7.5) * 0.55;
      batPulse = 1.85 + Math.sin(elapsed * 7.5 + Math.PI) * 0.65;
    } else if (this.mood === 'speaking') {
      const voiceWave = Math.sin(elapsed * 15.0) * 0.3 + Math.sin(elapsed * 9.3) * 0.25;
      eyePulse = 2.05 + voiceWave;
      batPulse = 1.7 + Math.sin(elapsed * 7.0) * 0.35;
    } else if (this.mood === 'error') {
      eyePulse = 1.9 + Math.sin(elapsed * 14.0) * 0.55;
      batPulse = 1.9 + Math.sin(elapsed * 14.0) * 0.55;
    }

    eyePulse += this.hoverBlend * 0.35;
    const lerpFactor = Math.min(1, dt * 8);

    for (const mat of this.eyeMaterials) {
      mat.emissive.lerp(targetEyeColor, lerpFactor);
      mat.emissiveIntensity = eyePulse;
    }
    for (const mat of this.batteryMaterials) {
      mat.emissive.lerp(targetBatColor, lerpFactor);
      mat.emissiveIntensity = batPulse;
    }

    this.eyeLight.color.lerp(targetEyeColor, lerpFactor);
    this.eyeLight.intensity = 1.05 + (eyePulse - 1.2) * 0.45;

    this.eyeHaloMat.color.lerp(targetEyeColor, lerpFactor);
    this.eyeHaloMat.opacity = (0.28 + (eyePulse - 1.4) * 0.14) * (0.35 + 0.65 * blinkScaleY);

    this.thrusterMat.color.lerp(targetBatColor, lerpFactor);
    const thrustScale = 0.55 + Math.min(0.32, speed * 0.16) + Math.sin(elapsed * 8) * 0.04;
    this.thrusterHalo.scale.set(thrustScale, thrustScale * 0.42, 1);
    this.thrusterMat.opacity = 0.36 + Math.min(0.45, speed * 0.22);
  }
}
