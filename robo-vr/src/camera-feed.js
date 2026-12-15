import * as THREE from 'three';

/**
 * Manages the live device camera feed (rear camera preferred for VR headset passthrough)
 * rendered onto a frustum-locked backdrop plane attached to the active Three.js camera.
 * Features a 3D radial cosmic portal/shockwave transition so space visually rushes
 * toward and engulfs the player when leaving the real-world camera view.
 */
export class CameraPassthrough {
  constructor(camera) {
    this.camera = camera;
    this.distance = 28;
    this.stream = null;
    this.isStarting = false;
    this.isActive = false;
    this.hasError = false;
    this.wanted = false;

    this.opacity = 0;
    this.targetOpacity = 0;
    this.fadeSpeed = 2.5;

    // 0 = full camera passthrough, 0 -> 1 = cosmic wave rushing toward player and engulfing camera
    this.portalProgress = 0;
    this.targetPortalProgress = 0;
    this.portalSpeed = 1 / 1.35;

    this.video = document.createElement('video');
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('webkit-playsinline', '');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.style.display = 'none';
    document.body.appendChild(this.video);

    this.texture = new THREE.VideoTexture(this.video);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.texture },
        uOpacity: { value: 0 },
        uPortalProgress: { value: 0 },
        uAspect: { value: 1.0 },
        uUvScale: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform float uPortalProgress;
        uniform float uAspect;
        uniform vec2 uUvScale;
        varying vec2 vUv;

        void main() {
          vec2 centered = vUv - 0.5;
          vec2 metric = vec2(centered.x * uAspect, centered.y);
          float dist = length(metric);
          float maxDist = length(vec2(0.5 * uAspect, 0.5));

          float alpha = uOpacity;
          vec2 sampleCentered = centered;
          vec3 rimGlow = vec3(0.0);

          if (uPortalProgress > 0.001) {
            // Accelerating curve so space starts far ahead and rushes rapidly over the viewer
            float accel = pow(clamp(uPortalProgress, 0.0, 1.0), 1.55);
            float radius = accel * (maxDist + 0.36);
            float edgeSoft = 0.065 + 0.14 * accel;

            // Inside the approaching space wave is transparent (revealing 3D space rushing in)
            float outsideMask = smoothstep(radius - edgeSoft, radius + edgeSoft * 0.45, dist);
            alpha *= outsideMask;

            // Radial shockwave distortion & glowing cosmic rim at the advancing boundary
            float rimDist = abs(dist - radius);
            float rim = exp(-rimDist * rimDist / max(0.0005, edgeSoft * edgeSoft * 0.85));
            float activeEdge = smoothstep(0.0, 0.04, uPortalProgress) * smoothstep(1.0, 0.90, uPortalProgress);
            rim *= activeEdge;

            // Push camera pixels outward slightly as the space wave rushes forward
            sampleCentered *= (1.0 - rim * 0.16);

            vec3 cyanEdge = vec3(0.35, 0.95, 1.0);
            vec3 violetEdge = vec3(0.52, 0.32, 1.0);
            rimGlow = mix(violetEdge, cyanEdge, smoothstep(radius - edgeSoft, radius + edgeSoft, dist)) * rim * 1.45;
          }

          if (alpha < 0.004 && length(rimGlow) < 0.01) discard;

          vec2 uv = sampleCentered * uUvScale + 0.5;
          vec4 tex = texture2D(uMap, clamp(uv, 0.0, 1.0));
          vec3 finalCol = tex.rgb + rimGlow;
          float finalAlpha = clamp(alpha + length(rimGlow) * 0.45, 0.0, 1.0);

          gl_FragColor = vec4(finalCol, finalAlpha);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.mesh.position.set(0, 0, -this.distance);
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.camera.add(this.mesh);
  }

  async start() {
    this.wanted = true;
    this.targetOpacity = 1;
    this.fadeSpeed = 2.8;
    this.portalProgress = 0;
    this.targetPortalProgress = 0;
    this.material.uniforms.uPortalProgress.value = 0;

    if (this.stream) {
      if (this.video.paused) {
        try {
          await this.video.play();
        } catch {
          // Will retry on user gesture
        }
      }
      this.isActive = true;
      this.mesh.visible = true;
      return true;
    }

    if (this.isStarting) return false;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      this.hasError = true;
      return false;
    }

    this.isStarting = true;
    this.hasError = false;

    const constraintsList = [
      {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      },
      {
        video: { facingMode: 'environment' },
        audio: false,
      },
      {
        video: true,
        audio: false,
      },
    ];

    let acquiredStream = null;
    for (const constraints of constraintsList) {
      try {
        acquiredStream = await navigator.mediaDevices.getUserMedia(constraints);
        if (acquiredStream) break;
      } catch {
        // Try next constraint fallback
      }
    }

    this.isStarting = false;

    if (!acquiredStream) {
      this.hasError = true;
      this.isActive = false;
      return false;
    }

    if (!this.wanted) {
      acquiredStream.getTracks().forEach((t) => t.stop());
      return false;
    }

    this.stream = acquiredStream;
    this.video.srcObject = acquiredStream;

    try {
      await this.video.play();
    } catch {
      // Browser may require gesture; unlockPlayback() will resume
    }

    this.isActive = true;
    this.mesh.visible = true;
    return true;
  }

  unlockPlayback() {
    if (this.wanted && this.stream && this.video.paused) {
      this.video.play().catch(() => {});
    } else if (this.wanted && !this.stream && !this.isStarting) {
      this.start();
    }
  }

  fadeOut(durationSec = 1.35) {
    this.wanted = false;
    this.targetPortalProgress = 1;
    this.portalSpeed = 1 / Math.max(0.2, durationSec);
  }

  fadeIn(durationSec = 0.45) {
    this.wanted = true;
    this.portalProgress = 0;
    this.targetPortalProgress = 0;
    this.material.uniforms.uPortalProgress.value = 0;
    this.targetOpacity = 1;
    this.fadeSpeed = 1 / Math.max(0.08, durationSec);
    this.start();
  }

  update(dt, stereoMode = false) {
    const videoReady =
      this.isActive &&
      this.video.readyState >= this.video.HAVE_CURRENT_DATA &&
      this.video.videoWidth > 0 &&
      this.video.videoHeight > 0;

    if (this.portalProgress < this.targetPortalProgress) {
      this.portalProgress = Math.min(
        this.targetPortalProgress,
        this.portalProgress + dt * this.portalSpeed
      );
    } else if (this.portalProgress > this.targetPortalProgress) {
      this.portalProgress = Math.max(
        this.targetPortalProgress,
        this.portalProgress - dt * this.portalSpeed
      );
    }
    this.material.uniforms.uPortalProgress.value = this.portalProgress;

    // When portal wave finishes engulfing the camera, drop opacity to 0
    if (!this.wanted && this.portalProgress >= 0.995) {
      this.targetOpacity = 0;
      this.opacity = 0;
    }

    const effectiveTarget = videoReady ? this.targetOpacity : 0;

    if (this.opacity < effectiveTarget) {
      this.opacity = Math.min(effectiveTarget, this.opacity + dt * this.fadeSpeed);
    } else if (this.opacity > effectiveTarget) {
      this.opacity = Math.max(effectiveTarget, this.opacity - dt * this.fadeSpeed);
    }

    if (this.opacity <= 0.004 || this.portalProgress >= 0.999) {
      this.mesh.visible = false;
      this.material.uniforms.uOpacity.value = 0;
      if (!this.wanted && this.stream && !this.video.paused) {
        try {
          this.video.pause();
        } catch {
          // Ignore pause error
        }
      }
      return;
    }

    this.mesh.visible = true;
    this.material.uniforms.uOpacity.value = this.opacity;

    // Fit plane to active eye/camera frustum at this.distance
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov || 68);
    const frustumH = 2 * this.distance * Math.tan(fovRad * 0.5);
    const fullAspect = this.camera.aspect || window.innerWidth / Math.max(1, window.innerHeight);
    const viewAspect = stereoMode ? fullAspect * 0.5 : fullAspect;

    const planeH = frustumH * 1.04;
    const planeW = frustumH * viewAspect * 1.04 + (stereoMode ? 0.12 : 0);
    this.mesh.scale.set(planeW, planeH, 1);
    this.material.uniforms.uAspect.value = viewAspect;

    const videoAspect = this.video.videoWidth / Math.max(1, this.video.videoHeight);

    let scaleX = 1.0;
    let scaleY = 1.0;
    if (viewAspect > videoAspect) {
      scaleY = videoAspect / viewAspect;
    } else {
      scaleX = viewAspect / videoAspect;
    }
    this.material.uniforms.uUvScale.value.set(scaleX, scaleY);
  }
}
