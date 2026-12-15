import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ISO/IEC 18004 QR Code Versions 1-6, ECC Level M (15% error recovery)
const QR_VERSIONS = [
  null,
  { version: 1, size: 21, totalData: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { version: 2, size: 25, totalData: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, totalData: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, totalData: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, size: 37, totalData: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, size: 41, totalData: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const msg = new Uint8Array(data.length + ecCount);
  msg.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return msg.slice(data.length);
}

export function computeFormatBits(mask) {
  const data = (0b00 << 3) | (mask & 7); // ECC Level M = 00
  let d = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((d >> i) & 1) {
      d ^= gen << (i - 10);
    }
  }
  return ((data << 10) | d) ^ 0x5412;
}

function buildCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxDataBits = spec.totalData * 8;
  const terminatorLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, terminatorLen);

  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(spec.totalData);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i * 8 + b];
    }
    dataBytes[i] = byte;
  }

  let padIdx = bits.length / 8;
  let toggle = true;
  while (padIdx < spec.totalData) {
    dataBytes[padIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }

  // Split into blocks, generate EC, and interleave
  const blockSize = spec.totalData / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataBytes.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }

  const finalBytes = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }
  return finalBytes;
}

function placeFunctionPatterns(spec) {
  const { size, version, align } = spec;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, dark) => {
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setModule(r, c, inOuter && (onBorder || inCore));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  for (const ar of align) {
    for (const ac of align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const onEdge = Math.abs(dr) === 2 || Math.abs(dc) === 2;
          const isCenter = dr === 0 && dc === 0;
          setModule(ar + dr, ac + dc, onEdge || isCenter);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (!reserved[6][i]) setModule(6, i, dark);
    if (!reserved[i][6]) setModule(i, 6, dark);
  }

  // Dark module
  setModule(4 * version + 9, 8, true);

  // Reserve format info slots
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 7; i++) reserved[size - 1 - i][8] = 1;
  for (let i = 0; i < 8; i++) reserved[8][size - 8 + i] = 1;

  return { modules, reserved };
}

function placeDataBits(modules, reserved, codewords) {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let dir = -1;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = dir === -1 ? size - 1 - step : step;
      for (let cOffset = 0; cOffset < 2; cOffset++) {
        const c = col - cOffset;
        if (!reserved[r][c]) {
          let bit = 0;
          if (bitIdx < totalBits) {
            const byteVal = codewords[bitIdx >> 3];
            bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          modules[r][c] = bit;
        }
      }
    }
    dir = -dir;
  }
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyFormatInfo(grid, mask) {
  const size = grid.length;
  const fmt = computeFormatBits(mask);
  const bit = (k) => (fmt >> k) & 1;

  for (let i = 0; i <= 5; i++) grid[8][i] = bit(14 - i);
  grid[8][7] = bit(8);
  grid[8][8] = bit(7);
  grid[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) grid[5 - i][8] = bit(5 - i);

  for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = bit(7 - i);
}

function computePenalty(grid) {
  const size = grid.length;
  let penalty = 0;

  // Rule 1: 5+ same-color consecutive modules in rows and columns
  for (let r = 0; r < size; r++) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runRow++;
        if (runRow === 5) penalty += 3;
        else if (runRow > 5) penalty += 1;
      } else {
        runRow = 1;
      }

      if (grid[c][r] === grid[c - 1][r]) {
        runCol++;
        if (runCol === 5) penalty += 3;
        else if (runCol > 5) penalty += 1;
      } else {
        runCol = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns
  const matchFinderLike = (arr, i) =>
    (arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 && arr[i + 4] === 1 &&
      arr[i + 5] === 0 && arr[i + 6] === 1 &&
      ((i >= 4 && !arr[i - 1] && !arr[i - 2] && !arr[i - 3] && !arr[i - 4]) ||
        (i + 10 < arr.length && !arr[i + 7] && !arr[i + 8] && !arr[i + 9] && !arr[i + 10])));

  for (let r = 0; r < size; r++) {
    const colArr = Array.from({ length: size }, (_, k) => grid[k][r]);
    for (let c = 0; c <= size - 7; c++) {
      if (matchFinderLike(grid[r], c)) penalty += 40;
      if (matchFinderLike(colArr, c)) penalty += 40;
    }
  }

  // Rule 4: Dark/light ratio balance
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) darkCount += grid[r][c];
  }
  const pct = (darkCount * 100) / (size * size);
  const prev5 = Math.floor(pct / 5) * 5;
  const next5 = Math.ceil(pct / 5) * 5;
  penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;

  return penalty;
}

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const spec = QR_VERSIONS.find((v) => v && bytes.length <= v.totalData - 2);
  if (!spec) {
    throw new Error(`Texto muito longo para QR V1-V6 ECC-M (${bytes.length} bytes).`);
  }

  const codewords = buildCodewords(bytes, spec);
  const { modules, reserved } = placeFunctionPatterns(spec);
  placeDataBits(modules, reserved, codewords);

  let bestGrid = null;
  let bestScore = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row) => new Uint8Array(row));
    const maskFn = MASK_FNS[mask];
    for (let r = 0; r < spec.size; r++) {
      for (let c = 0; c < spec.size; c++) {
        if (!reserved[r][c] && maskFn(r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    applyFormatInfo(candidate, mask);
    const score = computePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

export function renderQrTerminal(text, quiet = 4) {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const total = size + quiet * 2;

  // Light modules rendered as bright white blocks on black background for instant camera scan
  const isDark = (r, c) => {
    const mr = r - quiet;
    const mc = c - quiet;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
    return matrix[mr][mc] === 1;
  };

  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let rowStr = '  \x1b[97;40m';
    for (let c = 0; c < total; c++) {
      const topWhite = !isDark(r, c);
      const botWhite = r + 1 < total ? !isDark(r + 1, c) : true;
      if (topWhite && botWhite) rowStr += '█';
      else if (topWhite && !botWhite) rowStr += '▀';
      else if (!topWhite && botWhite) rowStr += '▄';
      else rowStr += ' ';
    }
    rowStr += '\x1b[0m';
    lines.push(rowStr);
  }
  return lines.join('\n');
}

function printQrBanner(url, verified = true) {
  console.log('');
  console.log('==============================================================');
  console.log('  ESCANEIE NO CELULAR PARA ABRIR O JOGO VR');
  console.log(`  URL: ${url}`);
  if (!verified) {
    console.log('  (Aguardando propagacao DNS — se falhar, recarregue em 5s)');
  }
  console.log('==============================================================');
  console.log('');
  console.log(renderQrTerminal(url));
  console.log('');
  console.log('  Mantenha esta janela aberta enquanto joga.');
  console.log('==============================================================');
  console.log('');
}

async function waitForUrlReachable(baseUrl, maxWaitMs = 12_000) {
  const probeUrl = `${baseUrl.replace(/\/$/, '')}/api/health`;
  const deadline = Date.now() + maxWaitMs;

  while (Date.now() < deadline) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(probeUrl, {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        return true;
      }
    } catch {
      clearTimeout(timer);
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(800, remaining)));
  }

  return false;
}

function runTunnel(port, cloudflaredPath) {
  const useCloudflared = Boolean(cloudflaredPath && cloudflaredPath.trim());
  const cmd = useCloudflared ? cloudflaredPath.trim() : 'ssh';
  const args = useCloudflared
    ? ['tunnel', '--url', `http://127.0.0.1:${port}`]
    : [
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        'ServerAliveInterval=30',
        '-o',
        'ServerAliveCountMax=3',
        '-R',
        `80:127.0.0.1:${port}`,
        'nokey@localhost.run',
      ];

  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

  let detectedUrl = null;
  let qrPrinted = false;
  let verifying = false;
  let fallbackTimer = null;
  let flushTimer = null;
  let closed = false;

  const verifyAndPrintQr = async () => {
    if (qrPrinted || verifying || !detectedUrl || closed) return;
    verifying = true;
    clearTimeout(fallbackTimer);
    clearTimeout(flushTimer);

    const reachable = await waitForUrlReachable(detectedUrl, useCloudflared ? 12_000 : 8_000);
    if (!qrPrinted && !closed && detectedUrl) {
      qrPrinted = true;
      printQrBanner(detectedUrl, reachable);
    }
  };

  const triggerQr = (delayMs) => {
    if (qrPrinted || verifying || !detectedUrl || flushTimer) return;
    clearTimeout(fallbackTimer);
    flushTimer = setTimeout(() => {
      verifyAndPrintQr();
    }, delayMs);
  };

  const inspectStream = (stream, target) => {
    let lineBuffer = '';
    stream.on('data', (chunk) => {
      target.write(chunk);
      if (qrPrinted || verifying) return;

      lineBuffer += chunk.toString('utf8');
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!detectedUrl) {
          const match = line.match(/https:\/\/[a-z0-9.-]+\.(?:trycloudflare\.com|lhr\.life)/i);
          if (match) {
            detectedUrl = match[0];
            fallbackTimer = setTimeout(() => triggerQr(50), useCloudflared ? 9000 : 1500);
          }
        }
        if (detectedUrl && (/precheck complete/i.test(line) || /registered tunnel connection/i.test(line))) {
          triggerQr(250);
        }
      }
    });
  };

  inspectStream(child.stdout, process.stdout);
  inspectStream(child.stderr, process.stderr);

  const forwardSignal = (sig) => {
    if (!child.killed) {
      try {
        child.kill(sig);
      } catch {
        child.kill();
      }
    }
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  child.on('error', (err) => {
    console.error(`[ERRO] Falha ao iniciar ${cmd}: ${err.message}`);
    process.exit(1);
  });

  child.on('close', (code) => {
    closed = true;
    clearTimeout(fallbackTimer);
    clearTimeout(flushTimer);
    process.exit(code ?? 0);
  });
}

// CLI entry point when executed directly
const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  if (process.argv[2] === '--test-qr') {
    const testUrl = process.argv[3] || 'https://playback-southwest-imposed-harper.trycloudflare.com';
    printQrBanner(testUrl, true);
    process.exit(0);
  }
  const port = Number(process.argv[2] || 8080);
  const cloudflaredPath = process.argv[3] || '';
  runTunnel(port, cloudflaredPath);
}
