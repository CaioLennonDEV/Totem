import * as THREE from 'three';

const FONT_STACK = "system-ui, -apple-system, 'Roboto', 'Segoe UI', sans-serif";
const UP = new THREE.Vector3(0, 1, 0);
const TEMP_RIGHT = new THREE.Vector3();
const TEMP_POS = new THREE.Vector3();

const BUTTON_SPECS = [
  {
    action: 'talk',
    label: 'FALAR',
    activeLabel: 'OUVINDO...',
    x: -0.56,
    bgTop: '#07427c',
    bgBottom: '#0b63ad',
    border: '#4de8ff',
    activeBgTop: '#085e54',
    activeBgBottom: '#0d8c73',
    activeBorder: '#5effb3',
  },
  {
    action: 'recenter',
    label: 'CENTRALIZAR',
    x: 0,
    bgTop: '#0b2547',
    bgBottom: '#133a6b',
    border: '#7cf4ff',
  },
  {
    action: 'menu',
    label: 'MENU',
    x: 0.56,
    bgTop: '#451c2d',
    bgBottom: '#6a263f',
    border: '#ff9b73',
  },
];

function getStatusPalette(statusText) {
  const s = String(statusText || '').toUpperCase();
  if (s.includes('PENS') || s.includes('PROCESS') || s.includes('AGUARD')) {
    return { bg: 'rgba(255, 184, 77, 0.24)', border: '#ffb84d', text: '#ffe6bd', dot: '#ffb84d' };
  }
  if (s.includes('OUV') || s.includes('ESCUT') || s.includes('MIC')) {
    return { bg: 'rgba(56, 232, 255, 0.24)', border: '#38e8ff', text: '#d4fcff', dot: '#38e8ff' };
  }
  if (s.includes('FAL') || s.includes('RESP')) {
    return { bg: 'rgba(77, 255, 159, 0.24)', border: '#4dff9f', text: '#caffdf', dot: '#4dff9f' };
  }
  if (s.includes('ERRO') || s.includes('OFF') || s.includes('INDISP') || s.includes('PERMISS')) {
    return { bg: 'rgba(255, 102, 102, 0.24)', border: '#ff6b6b', text: '#ffd4d4', dot: '#ff6b6b' };
  }
  return { bg: 'rgba(77, 255, 159, 0.22)', border: '#4dff9f', text: '#a8ffd0', dot: '#4dff9f' };
}

/**
 * 3D holographic dialog panel optimized for Cardboard & WebXR legibility,
 * featuring live interim voice preview and 3D gazeable action buttons.
 */
export class DialogPanel {
  constructor(parent, renderer = null) {
    this.parent = parent;
    this.renderer = renderer;
    this.maxAnisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);

    this.group = new THREE.Group();
    this.group.visible = false;
    this.parent.add(this.group);

    this.canvas = document.createElement('canvas');
    this.canvas.width = 1280;
    this.canvas.height = 900;
    this.ctx = this.canvas.getContext('2d');

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = this.maxAnisotropy;

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });

    this.panelWidth = 1.7;
    this.panelHeight = 1.2;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(this.panelWidth, this.panelHeight),
      this.material
    );
    this.mesh.renderOrder = 10;
    this.group.add(this.mesh);

    // Lightweight 3D pulsing status LED on header (avoids canvas redraws for pulse animation)
    this.statusDotMat = new THREE.MeshBasicMaterial({
      color: '#4dff9f',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    });
    this.statusDot = new THREE.Mesh(new THREE.CircleGeometry(0.022, 18), this.statusDotMat);
    this.statusDot.position.set(-this.panelWidth * 0.5 + 0.095, this.panelHeight * 0.5 - 0.095, 0.01);
    this.statusDot.renderOrder = 12;
    this.group.add(this.statusDot);

    this.actionButtons = [];
    this.hoveredButton = null;
    this._createActionButtons();

    this.baseY = 1.48;
    this.openProgress = 0;
    this.status = '';
    this.micActive = false;
    this.interimUserText = '';
    this.entries = [];

    this._dirty = false;
    this._redrawAccum = 0;
  }

  _createActionButtons() {
    const btnW = 0.5;
    const btnH = 0.165;
    const rowY = -this.panelHeight * 0.5 - 0.125;

    for (const spec of BUTTON_SPECS) {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 132;
      const ctx = canvas.getContext('2d');

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.maxAnisotropy;

      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });

      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(btnW, btnH), mat);
      mesh.position.set(spec.x, rowY, 0.02);
      mesh.renderOrder = 11;
      mesh.userData = {
        panelAction: spec.action,
        spec,
        canvas,
        ctx,
        texture: tex,
        hovered: false,
        active: false,
        currentScale: 1,
      };

      this._drawButtonCanvas(mesh);
      this.group.add(mesh);
      this.actionButtons.push(mesh);
    }
  }

  _drawButtonCanvas(mesh) {
    const { spec, canvas, ctx, texture, hovered, active } = mesh.userData;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const isActiveTalk = spec.action === 'talk' && active;
    const top = isActiveTalk ? spec.activeBgTop : spec.bgTop;
    const bottom = isActiveTalk ? spec.activeBgBottom : spec.bgBottom;
    const border = hovered ? '#ffffff' : isActiveTalk ? spec.activeBorder : spec.border;

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, top);
    grad.addColorStop(1, bottom);

    this._drawRoundedRect(ctx, 8, 8, W - 16, H - 16, 28);
    ctx.fillStyle = grad;
    ctx.fill();

    if (hovered) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
    }

    ctx.strokeStyle = border;
    ctx.lineWidth = hovered ? 8 : 5;
    ctx.stroke();

    const label = isActiveTalk && spec.activeLabel ? spec.activeLabel : spec.label;
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 42px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, W / 2, H / 2 + 2);

    texture.needsUpdate = true;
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

  _breakLongWord(ctx, word, maxWidth) {
    const parts = [];
    let chunk = '';
    for (const ch of word) {
      const next = chunk + ch;
      if (ctx.measureText(next).width <= maxWidth || chunk.length === 0) {
        chunk = next;
      } else {
        parts.push(chunk);
        chunk = ch;
      }
    }
    if (chunk) parts.push(chunk);
    return parts;
  }

  _cleanDialogText(raw) {
    let text = String(raw || '').trim();
    text = text
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\\t/g, '  ')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'");

    text = text
      .replace(/^\s*\{[\s\S]*?"(?:output|reply|text|response|message|answer|content)"\s*:\s*"?/, '')
      .replace(/["\s}]+$/, (m) => (m.includes('?') || m.includes('.') || m.includes('!') ? m : ''));

    return text.trim();
  }

  _parseStructuredItems(text) {
    const rawLines = text.split(/\r?\n/);
    const items = [];

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        if (items.length > 0 && items[items.length - 1].type !== 'gap') {
          items.push({ type: 'gap', text: '' });
        }
        continue;
      }

      // Section Headers: **Title** or ### Title
      const headerMatch = trimmed.match(/^(\*\*|###\s*)(.+?)\1?$/);
      if (headerMatch && (trimmed.startsWith('**') || trimmed.startsWith('###'))) {
        const title = trimmed.replace(/^(\*\*|###\s*)/, '').replace(/\*\*$/, '').trim();
        items.push({ type: 'header', text: title });
        continue;
      }

      // Bullet list items: - Item or * Item or • Item
      const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (bulletMatch) {
        const cleanBullet = bulletMatch[1].replace(/\*\*(.+?)\*\*/g, '$1').trim();
        items.push({ type: 'bullet', text: cleanBullet });
        continue;
      }

      // Regular text (strip inline markdown bold stars)
      const cleanNormal = trimmed.replace(/\*\*(.+?)\*\*/g, '$1').trim();
      items.push({ type: 'text', text: cleanNormal });
    }

    return items;
  }

  _wrapText(ctx, text, maxWidth) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [''];

    const lines = [];
    let current = '';
    for (const rawWord of words) {
      if (ctx.measureText(rawWord).width > maxWidth) {
        if (current) {
          lines.push(current);
          current = '';
        }
        const pieces = this._breakLongWord(ctx, rawWord, maxWidth);
        for (let i = 0; i < pieces.length - 1; i++) {
          lines.push(pieces[i]);
        }
        current = pieces[pieces.length - 1] || '';
        continue;
      }

      const candidate = current ? `${current} ${rawWord}` : rawWord;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = rawWord;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  _buildRenderBlock(ctx, entry, bodyW) {
    const cleanText = this._cleanDialogText(entry.text);
    const items = this._parseStructuredItems(cleanText);
    const maxWidth = bodyW - 48;

    let estLines = 0;
    for (const it of items) {
      if (it.type === 'gap') estLines += 0.5;
      else estLines += Math.max(1, Math.ceil(it.text.length / 58));
    }

    let fontSize = 44;
    let lineH = 56;
    let gapH = 14;
    let speakerH = 44;

    if (estLines > 10) {
      fontSize = 29;
      lineH = 37;
      gapH = 10;
      speakerH = 36;
    } else if (estLines > 4) {
      fontSize = 35;
      lineH = 45;
      gapH = 12;
      speakerH = 40;
    }

    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;

    const renderLines = [];
    for (const it of items) {
      if (it.type === 'gap') {
        renderLines.push({ type: 'gap', text: '', h: gapH });
        continue;
      }

      const isBullet = it.type === 'bullet';
      const effMaxW = isBullet ? maxWidth - 34 : maxWidth;
      const wrapped = this._wrapText(ctx, it.text, effMaxW);

      wrapped.forEach((lineText, idx) => {
        renderLines.push({
          type: it.type,
          text: lineText,
          isBulletHead: isBullet && idx === 0,
          isBulletBody: isBullet && idx > 0,
          h: lineH,
        });
      });
    }

    let totalLinesH = 0;
    for (const rl of renderLines) {
      totalLinesH += rl.h;
    }

    const cardPadY = 16;
    const blockH = cardPadY * 2 + speakerH + totalLinesH;

    return {
      speaker: entry.speaker,
      isUser: entry.isUser,
      fontSize,
      lineH,
      gapH,
      speakerH,
      cardPadY,
      lines: renderLines,
      height: blockH,
    };
  }

  _render() {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);

    const palette = getStatusPalette(this.status);
    this.statusDotMat.color.set(palette.dot);

    // High-contrast dark backdrop for VR legibility
    ctx.fillStyle = 'rgba(4, 12, 28, 0.95)';
    ctx.strokeStyle = '#38e8ff';
    ctx.lineWidth = 7;
    this._drawRoundedRect(ctx, 14, 14, W - 28, H - 28, 34);
    ctx.fill();
    ctx.stroke();

    // Header bar
    ctx.fillStyle = 'rgba(0, 155, 220, 0.18)';
    this._drawRoundedRect(ctx, 32, 30, W - 64, 96, 20);
    ctx.fill();

    // Header title (leave room on left for 3D status LED dot)
    ctx.fillStyle = '#9cf8ff';
    ctx.font = `800 44px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Sophia', 106, 78);

    // Dynamic status pill
    const statusLabel = String(this.status || '').toUpperCase();
    ctx.font = `800 34px ${FONT_STACK}`;
    const pillW = Math.max(220, Math.min(440, Math.ceil(ctx.measureText(statusLabel).width) + 64));
    const pillH = 58;
    const pillX = W - 54 - pillW;
    const pillY = 49;

    ctx.fillStyle = palette.bg;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 3.5;
    this._drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 29);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(statusLabel, pillX + pillW / 2, pillY + pillH / 2 + 1);

    // Layout bounds
    const bodyX = 52;
    const bodyY = 144;
    const bodyW = W - 104;
    const hasInterim = Boolean(this.interimUserText);
    const interimBoxH = hasInterim ? 86 : 0;
    const footerY = H - 78;
    const bodyMaxY = footerY - 12 - (hasInterim ? interimBoxH + 14 : 0);

    // Build styled blocks per entry (Cardboard-optimized bold 54px body, 36px speaker)
    const lineH = 68;
    const speakerH = 46;
    const cardPadY = 16;
    const cardGap = 16;

    const blocks = [];
    for (const entry of this.entries) {
      blocks.push(this._buildRenderBlock(ctx, entry, bodyW));
    }

    // Fit latest message blocks from bottom up; if latest message exceeds area, show from top cleanly
    const availableH = Math.max(120, bodyMaxY - bodyY);
    const visibleBlocks = [];
    let usedH = 0;

    for (let i = blocks.length - 1; i >= 0 && visibleBlocks.length < 3; i--) {
      const b = blocks[i];
      const extraGap = visibleBlocks.length > 0 ? cardGap : 0;
      if (usedH + b.height + extraGap <= availableH) {
        visibleBlocks.unshift(b);
        usedH += b.height + extraGap;
      } else if (visibleBlocks.length === 0) {
        // Fit lines starting from the top of the message so the title and diagnosis are never cut off
        let accumH = b.cardPadY * 2 + b.speakerH;
        const keptLines = [];
        for (const line of b.lines) {
          if (accumH + line.h <= availableH) {
            keptLines.push(line);
            accumH += line.h;
          } else {
            break;
          }
        }
        visibleBlocks.unshift({
          ...b,
          lines: keptLines.length > 0 ? keptLines : b.lines.slice(0, 4),
          height: accumH,
        });
        break;
      } else {
        break;
      }
    }

    let cursorY = bodyY + 4;
    for (const block of visibleBlocks) {
      // Subtle speaker card for instant visual separation
      ctx.fillStyle = block.isUser ? 'rgba(255, 174, 72, 0.12)' : 'rgba(30, 175, 235, 0.13)';
      ctx.strokeStyle = block.isUser ? 'rgba(255, 188, 98, 0.45)' : 'rgba(77, 232, 255, 0.35)';
      ctx.lineWidth = 2.5;
      this._drawRoundedRect(ctx, bodyX, cursorY, bodyW, block.height, 22);
      ctx.fill();
      ctx.stroke();

      let innerY = cursorY + block.cardPadY;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `800 ${Math.max(28, block.fontSize)}px ${FONT_STACK}`;
      ctx.fillStyle = block.isUser ? '#ffc978' : '#6ef4ff';
      ctx.fillText(String(block.speaker || 'ROBO V1').toUpperCase(), bodyX + 24, innerY);
      innerY += block.speakerH;

      for (const line of block.lines) {
        if (line.type === 'gap') {
          innerY += line.h;
          continue;
        }

        if (line.type === 'header') {
          ctx.font = `800 ${block.fontSize + 2}px ${FONT_STACK}`;
          ctx.fillStyle = block.isUser ? '#ffd494' : '#5ef2ff';
          ctx.fillText(line.text, bodyX + 24, innerY);
        } else if (line.type === 'bullet') {
          ctx.font = `600 ${block.fontSize}px ${FONT_STACK}`;
          if (line.isBulletHead) {
            ctx.fillStyle = block.isUser ? '#ffc978' : '#5ef2ff';
            ctx.fillText('•', bodyX + 24, innerY);
          }
          ctx.fillStyle = block.isUser ? '#fff6e8' : '#ffffff';
          ctx.fillText(line.text, bodyX + 54, innerY);
        } else {
          ctx.font = `600 ${block.fontSize}px ${FONT_STACK}`;
          ctx.fillStyle = block.isUser ? '#fff6e8' : '#ffffff';
          ctx.fillText(line.text, bodyX + 24, innerY);
        }
        innerY += line.h;
      }

      cursorY += block.height + cardGap;
    }

    // Live interim voice preview bar
    if (hasInterim) {
      const boxY = footerY - 14 - interimBoxH;
      ctx.fillStyle = 'rgba(0, 195, 255, 0.16)';
      ctx.strokeStyle = '#4de8ff';
      ctx.lineWidth = 3;
      this._drawRoundedRect(ctx, bodyX, boxY, bodyW, interimBoxH, 20);
      ctx.fill();
      ctx.stroke();

      ctx.font = `700 38px ${FONT_STACK}`;
      ctx.fillStyle = '#d4fbff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      let preview = `VOCÊ: "${this.interimUserText}"`;
      while (preview.length > 14 && ctx.measureText(preview).width > bodyW - 44) {
        preview = `VOCÊ: "…${preview.slice(9)}`;
      }
      ctx.fillText(preview, bodyX + 22, boxY + interimBoxH / 2 + 1);
    }

    // Footer divider & legible hint
    ctx.strokeStyle = 'rgba(77, 232, 255, 0.32)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(46, footerY);
    ctx.lineTo(W - 46, footerY);
    ctx.stroke();

    ctx.fillStyle = '#c8ecff';
    ctx.font = `600 32px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Fale sua pergunta • Use os botões abaixo ou toque no robô', W / 2, H - 40);

    this.texture.needsUpdate = true;
    this._dirty = false;
  }

  open(playerPos, playerForward, localToExperience = false) {
    this.baseY = THREE.MathUtils.clamp((playerPos?.y ?? 1.6) - 0.12, 1.25, 1.75);

    if (localToExperience) {
      // Anchored directly in the red frame area beside the robot & lit planet limb
      this.group.position.set(-0.54, this.baseY, -1.75);
      this.group.rotation.set(0, 0.18, 0);
    } else {
      const fwd = playerForward || new THREE.Vector3(0, 0, -1);
      const origin = playerPos || new THREE.Vector3(0, 1.6, 0);
      TEMP_RIGHT.crossVectors(fwd, UP);
      if (TEMP_RIGHT.lengthSq() < 0.0001) {
        TEMP_RIGHT.set(1, 0, 0);
      } else {
        TEMP_RIGHT.normalize();
      }

      TEMP_POS.copy(origin)
        .addScaledVector(fwd, 1.75)
        .addScaledVector(TEMP_RIGHT, -0.54);
      TEMP_POS.y = this.baseY;

      this.group.position.copy(TEMP_POS);
      this.group.lookAt(origin.x, this.baseY, origin.z);
    }

    const wasVisible = this.group.visible;
    this.group.visible = true;
    if (!wasVisible) {
      this.openProgress = 0;
      this.material.opacity = 0;
      this.statusDotMat.opacity = 0;
      for (const btn of this.actionButtons) {
        btn.material.opacity = 0;
      }
    }

    if (this.entries.length === 0) {
      this.entries = [
        {
          speaker: 'ROBO V1',
          text: 'Olá, viajante! Sistemas neurais prontos. O que você gostaria de saber sobre inovação hoje?',
          isUser: false,
        },
      ];
    }

    this._render();
  }

  showText(text, speaker = 'ROBO V1', status = '', isUser = false) {
    this.status = String(status || '');
    if (isUser) {
      this.interimUserText = '';
    }
    this.entries.push({
      speaker: String(speaker || 'ROBO V1'),
      text: String(text || ''),
      isUser: Boolean(isUser),
    });
    if (this.entries.length > 8) {
      this.entries = this.entries.slice(-8);
    }
    this._render();
  }

  setInterimUser(text) {
    const clean = String(text || '').trim();
    if (clean === this.interimUserText) return;
    this.interimUserText = clean;
    this._dirty = true;
  }

  clearInterimUser() {
    if (!this.interimUserText) return;
    this.interimUserText = '';
    this._dirty = true;
  }

  setStatus(status, micActive) {
    let changed = false;
    if (status !== undefined && status !== null) {
      const nextStatus = String(status || '');
      if (nextStatus !== this.status) {
        this.status = nextStatus;
        changed = true;
      }
    }

    if (typeof micActive === 'boolean' && micActive !== this.micActive) {
      this.micActive = micActive;
      changed = true;
      for (const btn of this.actionButtons) {
        if (btn.userData.panelAction === 'talk') {
          btn.userData.active = micActive;
          this._drawButtonCanvas(btn);
        }
      }
    }

    if (changed) {
      this._render();
    }
  }

  setHoveredButton(meshOrNull) {
    const next = meshOrNull || null;
    if (next === this.hoveredButton) return;

    const prev = this.hoveredButton;
    this.hoveredButton = next;

    if (prev && prev.userData) {
      prev.userData.hovered = false;
      this._drawButtonCanvas(prev);
    }
    if (next && next.userData) {
      next.userData.hovered = true;
      this._drawButtonCanvas(next);
    }
  }

  clear() {
    this.entries = [];
    this.interimUserText = '';
    this._render();
  }

  hide() {
    this.group.visible = false;
    this.material.opacity = 0;
    this.statusDotMat.opacity = 0;
    this.openProgress = 0;
    this.entries = [];
    this.interimUserText = '';
    this.status = '';
    this.setHoveredButton(null);
    for (const btn of this.actionButtons) {
      btn.material.opacity = 0;
      btn.userData.currentScale = 1;
      btn.scale.setScalar(1);
    }
  }

  update(dt, elapsed) {
    if (!this.group.visible) return;

    if (this.openProgress < 1) {
      this.openProgress = Math.min(1, this.openProgress + dt * 2.6);
      const eased = 1 - Math.pow(1 - this.openProgress, 3);
      this.material.opacity = eased;
      this.statusDotMat.opacity = eased;
      for (const btn of this.actionButtons) {
        btn.material.opacity = eased;
      }
      this.group.scale.setScalar(0.88 + 0.12 * eased);
    } else {
      // Gentle LED pulse synced to active state without redrawing canvas
      const upper = this.status.toUpperCase();
      const pulseSpeed = upper.includes('PENS') ? 7.5 : this.micActive ? 4.8 : 2.2;
      this.statusDotMat.opacity = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(elapsed * pulseSpeed));
    }

    this.group.position.y = this.baseY + Math.sin(elapsed * 1.5) * 0.012;

    // Smooth button hover scales
    const scaleLerp = Math.min(1, dt * 12);
    for (const btn of this.actionButtons) {
      const targetScale = btn.userData.hovered ? 1.09 : 1.0;
      btn.userData.currentScale += (targetScale - btn.userData.currentScale) * scaleLerp;
      btn.scale.setScalar(btn.userData.currentScale);
    }

    // Throttled redraw (~100ms) for live interim voice text / streaming
    if (this._dirty) {
      this._redrawAccum += dt;
      if (this._redrawAccum >= 0.1) {
        this._redrawAccum = 0;
        this._render();
      }
    }
  }
}
