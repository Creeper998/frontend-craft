#!/usr/bin/env node
/**
 * Zero-dependency headless Chromium visual & perceptual audit tool.
 * Runs a dense continuous width sweep (29 widths across 360..2560px, covering compact
 * mobile, flagship mobile, tablet, laptop 1440, 23-27" Full HD 1920, and 27" QHD 2560)
 * by default to auto-discover content-driven breakage islands, alongside 4 anchor
 * screenshots (1920, 1440, 440, 360), HTTP/load failure checks, compositor-verified
 * occlusion, ancestor & semantic-tail ellipsis clipping, alpha-composited CSS Color 4 /
 * OKLCH APCA contrast, WCAG 2.2 touch targets, and cross-route main-rail drift.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const VIEWPORT_PRESETS = {
  'compact-mobile': { width: 360, height: 800, dpr: 3, mobile: true },
  'iphone-std': { width: 393, height: 852, dpr: 3, mobile: true },
  'android-flagship': { width: 412, height: 915, dpr: 2.625, mobile: true },
  'iphone-pro-max': { width: 440, height: 956, dpr: 3, mobile: true },
  'tablet': { width: 820, height: 1180, dpr: 2, mobile: true },
  'laptop': { width: 1280, height: 800, dpr: 2, mobile: false },
  'desktop': { width: 1440, height: 900, dpr: 1, mobile: false },
  'fhd': { width: 1920, height: 1080, dpr: 1, mobile: false },
  'wide': { width: 1920, height: 1080, dpr: 1, mobile: false },
  'qhd': { width: 2560, height: 1440, dpr: 1, mobile: false },
};

// Dense fluid sweep covering compact mobile (360), flagship mobile (440), narrow container-query traps,
// tablet (768-820), laptop (1280-1536), 23-27" FHD desktop (1920), and 27" QHD monitor (2560)
const DEFAULT_SWEEP_WIDTHS = [
  360, 380, 393, 412, 430, 440, 460, 480, 500, 520, 560, 600,
  640, 680, 720, 768, 820, 880, 960, 1024, 1120, 1200, 1280,
  1360, 1440, 1536, 1680, 1920, 2560,
];

function resolveViewport(spec) {
  const key = String(spec).trim().toLowerCase();
  if (VIEWPORT_PRESETS[key]) return { name: key, ...VIEWPORT_PRESETS[key] };
  const m = key.match(/^(\d+)(?:x(\d+))?$/);
  if (!m) throw new Error(`Invalid viewport width/preset: ${spec}`);
  const width = Number(m[1]);
  if (width < 240 || width > 3840) throw new Error(`Viewport width out of range (240..3840): ${spec}`);
  const mobile = width <= 500;
  const height = m[2]
    ? Number(m[2])
    : width <= 375 ? 800
    : width <= 405 ? 852
    : width <= 425 ? 915
    : width <= 500 ? 956
    : width <= 900 ? 1024
    : width >= 2400 ? 1440
    : width >= 1800 ? 1080
    : 900;
  const dpr = mobile ? 3 : 1;
  return { name: String(width), width, height, dpr, mobile };
}

function printHelp() {
  console.log(`Usage: node visual-audit.mjs <url1> [url2 ...] [options]

Options:
  --widths <list>    Comma-separated widths or presets (default: 1920,1440,440,360)
                     Presets: compact-mobile (360x800), iphone-std (393x852),
                     android-flagship (412x915), iphone-pro-max (440x956),
                     tablet (820x1180), laptop (1280x800), desktop (1440x900),
                     fhd/wide (1920x1080), qhd (2560x1440)
  --profile <mode>   Cognitive density budget: showcase | workspace | none (default: none)
  --sweep            Enable dense fluid sweep across 360..2560px (29 widths; ON by default)
  --no-sweep         Skip the 29-width fluid sweep and capture only --widths anchor views
  --freeze-motion    Freeze CSS animations & transitions for deterministic visual diffing
  --color-scheme <m> Emulate color scheme: dark | light (applies prefers-color-scheme + theme root)
  --click <sel>      Click element(s) after load before auditing (CSS selector or text=Label; repeatable)
  --click-wait <ms>  Settle wait after each --click in ms (default: 600)
  --out <dir>        Output directory for PNGs and report.json (default: temp dir)
  --wait <ms>        Extra settle wait after load in ms (default: 1500)
  --timeout <ms>     Navigation timeout per page in ms (default: 30000)
  --full             Also capture full-page screenshots
  --locale <tag>     Accept-Language header (default: zh-CN)
  --chrome <path>    Explicit Chromium/Chrome executable path (or CHROME_BIN env)
  --no-sandbox       Launch Chrome without its sandbox (off by default; or VISUAL_AUDIT_NO_SANDBOX=1)
  --json             Print full JSON report to stdout
  --help             Show this help message`);
}

function parseArgs(argv) {
  const opts = {
    urls: [],
    viewports: [resolveViewport(1920), resolveViewport(1440), resolveViewport(440), resolveViewport(360)],
    profile: 'none',
    sweep: true,
    freezeMotion: false,
    colorScheme: null,
    clicks: [],
    clickWait: 600,
    out: null,
    wait: 1500,
    timeout: 30000,
    full: false,
    locale: 'zh-CN',
    chrome: process.env.CHROME_BIN || null,
    json: false,
    help: false,
    noSandbox: process.env.VISUAL_AUDIT_NO_SANDBOX === '1',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--full') {
      opts.full = true;
    } else if (arg === '--profile') {
      const val = (argv[++i] || '').trim().toLowerCase();
      if (!['showcase', 'workspace', 'none'].includes(val)) {
        throw new Error(`Invalid --profile value (use showcase|workspace|none): ${val}`);
      }
      opts.profile = val;
    } else if (arg === '--sweep') {
      opts.sweep = true;
    } else if (arg === '--no-sweep') {
      opts.sweep = false;
    } else if (arg === '--freeze-motion') {
      opts.freezeMotion = true;
    } else if (arg === '--color-scheme') {
      const val = (argv[++i] || '').trim().toLowerCase();
      if (!['dark', 'light'].includes(val)) {
        throw new Error(`Invalid --color-scheme value (use dark|light): ${val}`);
      }
      opts.colorScheme = val;
    } else if (arg === '--click') {
      const sel = argv[++i];
      if (!sel) throw new Error('--click requires a selector or text=Label');
      opts.clicks.push(sel);
    } else if (arg === '--click-wait') {
      opts.clickWait = Number(argv[++i]);
      if (!Number.isFinite(opts.clickWait) || opts.clickWait < 0) throw new Error('--click-wait must be a non-negative number');
    } else if (arg === '--no-sandbox') {
      opts.noSandbox = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--widths') {
      const val = argv[++i];
      if (!val) throw new Error('--widths requires a value');
      opts.viewports = val.split(',').map((s) => resolveViewport(s));
    } else if (arg === '--out') {
      opts.out = argv[++i];
      if (!opts.out) throw new Error('--out requires a path');
    } else if (arg === '--wait') {
      opts.wait = Number(argv[++i]);
      if (!Number.isFinite(opts.wait) || opts.wait < 0) throw new Error('--wait must be a non-negative number');
    } else if (arg === '--timeout') {
      opts.timeout = Number(argv[++i]);
      if (!Number.isFinite(opts.timeout) || opts.timeout < 1000) throw new Error('--timeout must be >= 1000');
    } else if (arg === '--locale') {
      opts.locale = argv[++i] || 'zh-CN';
    } else if (arg === '--chrome') {
      opts.chrome = argv[++i];
      if (!opts.chrome) throw new Error('--chrome requires a path');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.urls.push(arg);
    }
  }
  return opts;
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findChromeCandidates(explicitPath) {
  if (explicitPath) {
    if (isExecutable(explicitPath)) return [explicitPath];
    throw new Error(`Chrome binary not executable: ${explicitPath}`);
  }

  const candidates = [];
  const home = os.homedir();

  const pwDir = path.join(home, '.cache', 'ms-playwright');
  if (fs.existsSync(pwDir)) {
    const entries = fs.readdirSync(pwDir);
    const headlessDirs = entries.filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
    for (const d of headlessDirs) {
      candidates.push(
        path.join(pwDir, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(pwDir, d, 'chrome-linux', 'headless_shell'),
        path.join(pwDir, d, 'chrome-mac-arm64', 'chrome-headless-shell'),
        path.join(pwDir, d, 'chrome-mac', 'chrome-headless-shell'),
      );
    }
    const fullDirs = entries.filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of fullDirs) {
      candidates.push(
        path.join(pwDir, d, 'chrome-linux64', 'chrome'),
        path.join(pwDir, d, 'chrome-linux', 'chrome'),
        path.join(pwDir, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(pwDir, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      );
    }
  }

  candidates.push(
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  );

  const pathDirs = (process.env.PATH || '').split(path.delimiter);
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    for (const dir of pathDirs) {
      if (dir) candidates.push(path.join(dir, bin));
    }
  }

  const found = [];
  const seen = new Set();
  for (const c of candidates) {
    if (!seen.has(c) && isExecutable(c)) {
      seen.add(c);
      found.push(c);
    }
  }
  if (found.length === 0) {
    throw new Error('No Chromium/Chrome binary found. Set CHROME_BIN or pass --chrome <path>.');
  }
  return found;
}

/** Minimal RFC 6455 WebSocket client over Node net socket (zero external deps, bounded timeouts). */
class MiniWebSocket {
  constructor(wsUrl) {
    this.wsUrl = new URL(wsUrl);
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.onMessage = null;
    this.onClose = null;
    this.closed = false;
  }

  connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const port = Number(this.wsUrl.port) || 80;
      const host = this.wsUrl.hostname || '127.0.0.1';
      const reqPath = this.wsUrl.pathname + this.wsUrl.search;
      const key = crypto.randomBytes(16).toString('base64');

      const socket = net.createConnection({ host, port });
      this.socket = socket;
      let upgraded = false;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { socket.destroy(); } catch {}
        reject(err);
      };

      const timer = setTimeout(() => fail(new Error(`WebSocket handshake timed out after ${timeoutMs}ms`)), timeoutMs);
      timer.unref();

      socket.on('error', (err) => fail(err));

      socket.on('close', () => {
        this.closed = true;
        if (!upgraded) fail(new Error('WebSocket closed before handshake completed'));
        if (this.onClose) this.onClose();
      });

      socket.on('connect', () => {
        const req = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ].join('\r\n');
        socket.write(req);
      });

      socket.on('data', (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!upgraded) {
          const headerEnd = this.buf.indexOf('\r\n\r\n');
          if (headerEnd === -1) return;
          const headerStr = this.buf.subarray(0, headerEnd).toString('utf8');
          if (!headerStr.includes(' 101 ')) {
            fail(new Error(`WebSocket handshake failed: ${headerStr.split('\r\n')[0]}`));
            return;
          }
          upgraded = true;
          settled = true;
          clearTimeout(timer);
          this.buf = this.buf.subarray(headerEnd + 4);
          resolve();
        }
        this._drainFrames();
      });
    });
  }

  _drainFrames() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + payloadLen) return;

      let payload = this.buf.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const maskKey = this.buf.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
      }

      this.buf = this.buf.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        try { this._sendFrame(0x0a, payload); } catch {}
        continue;
      }
      if (opcode === 0x0a) continue;

      if (opcode !== 0x00) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      } else {
        this.fragChunks.push(payload);
      }

      if (fin) {
        const full = Buffer.concat(this.fragChunks);
        const op = this.fragOpcode;
        this.fragChunks = [];
        this.fragOpcode = 0;
        if (op === 0x01 && this.onMessage) {
          this.onMessage(full.toString('utf8'));
        }
      }
    }
  }

  _sendFrame(opcode, payloadBuf) {
    if (this.closed || !this.socket || this.socket.destroyed) {
      throw new Error('WebSocket is closed');
    }
    const maskKey = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      maskKey.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      maskKey.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      maskKey.copy(header, 10);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ maskKey[i & 3];
    this.socket.write(Buffer.concat([header, masked]));
  }

  sendText(text) {
    this._sendFrame(0x01, Buffer.from(text, 'utf8'));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.socket && !this.socket.destroyed) {
        this.socket.write(Buffer.from([0x88, 0x80, 0, 0, 0, 0]));
        this.socket.destroy();
      }
    } catch {}
  }
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new MiniWebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect(timeoutMs = 10000) {
    this.ws.onMessage = (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP ${msg.error.message || JSON.stringify(msg.error)}`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of [...list]) fn(msg.params, msg.sessionId);
      }
    };
    this.ws.onClose = () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP connection closed'));
      }
      this.pending.clear();
    };
    await this.ws.connect(timeoutMs);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
    return () => {
      const arr = this.listeners.get(method);
      if (arr) this.listeners.set(method, arr.filter((f) => f !== fn));
    };
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    if (this.ws.closed) return Promise.reject(new Error(`CDP closed before sending ${method}`));
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP command timed out (${timeoutMs}ms): ${method}`));
        }
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.sendText(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome(chromeBin, noSandbox = false) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-chrome-'));
  const isHeadlessShell = path.basename(chromeBin).includes('headless');
  const args = [
    ...(isHeadlessShell ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    ...(noSandbox ? ['--no-sandbox'] : []),
    '--hide-scrollbars',
    'about:blank',
  ];

  const proc = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
      reject(new Error(`Timed out launching ${chromeBin}. stderr: ${stderr.slice(0, 500)}`));
    }, 15000);
    timer.unref();

    proc.on('exit', (code) => {
      clearTimeout(timer);
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
      reject(new Error(`${chromeBin} exited early (${code}). stderr: ${stderr.slice(0, 500)}`));
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });

  const cleanup = async () => {
    try {
      if (proc.exitCode === null) proc.kill('SIGTERM');
    } catch {}
    await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve();
      };
      proc.once('exit', finish);
      const t = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        finish();
      }, 800);
      t.unref();
    });
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };

  return { chromeBin, proc, wsUrl, userDataDir, cleanup };
}

async function launchFirstWorkingChrome(candidates, noSandbox = false) {
  const errors = [];
  for (const bin of candidates) {
    try {
      return await launchChrome(bin, noSandbox);
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(`All Chromium candidates failed:\n${errors.join('\n')}`);
}

function slugifyUrl(urlStr, index) {
  try {
    const u = new URL(urlStr);
    const raw = (u.pathname === '/' ? 'home' : u.pathname.replace(/^\/+|\/+$/g, ''))
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .slice(0, 48);
    return `${index + 1}-${raw || 'page'}`;
  } catch {
    return `${index + 1}-page`;
  }
}

const FREEZE_MOTION_CSS = '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; }';

const AUDIT_EXPRESSION = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isMobileVw = vw <= 500;
  const hOverflow = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const body = document.body;
  if (!body) return { viewport: { width: vw, height: vh }, emptyDocument: true };

  // Native Canvas 2D color resolver: handles rgb/rgba/hsl/oklch/oklab/lab/color(display-p3)/color-mix accurately
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = 1;
  colorCanvas.height = 1;
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();

  function parseColor(str) {
    if (!str || str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    if (colorCache.has(str)) return colorCache.get(str);
    let out = null;
    const m = str.match(/^rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)(?:,\\s*([\\d.]+))?\\)$/);
    if (m) {
      out = { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
    } else if (colorCtx) {
      colorCtx.clearRect(0, 0, 1, 1);
      colorCtx.fillStyle = 'rgba(0, 0, 0, 0)';
      colorCtx.fillStyle = str;
      colorCtx.fillRect(0, 0, 1, 1);
      const d = colorCtx.getImageData(0, 0, 1, 1).data;
      out = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
    if (out) colorCache.set(str, out);
    return out;
  }

  // Standard Porter-Duff source-over alpha compositing
  function compositeOver(src, dst) {
    if (!src || src.a <= 0) return dst;
    if (src.a >= 0.999) return { r: src.r, g: src.g, b: src.b, a: 1 };
    const a = src.a;
    return {
      r: Math.round(src.r * a + dst.r * (1 - a)),
      g: Math.round(src.g * a + dst.g * (1 - a)),
      b: Math.round(src.b * a + dst.b * (1 - a)),
      a: 1,
    };
  }

  function effectiveBg(el) {
    const chain = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      chain.push(cur);
      cur = cur.parentElement;
    }
    // Browser default canvas behind transparent html/body is white
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = chain.length - 1; i >= 0; i--) {
      const st = getComputedStyle(chain[i]);
      const c = parseColor(st.backgroundColor);
      if (c && c.a > 0) {
        const op = parseFloat(st.opacity);
        const effA = Number.isFinite(op) ? c.a * op : c.a;
        bg = compositeOver({ r: c.r, g: c.g, b: c.b, a: effA }, bg);
      }
    }
    return bg;
  }

  // APCA W3 0.0.98G-4g perceptual polarity contrast
  function srgbToY({ r, g, b }) {
    return 0.2126729 * Math.pow(r / 255, 2.4) + 0.7151522 * Math.pow(g / 255, 2.4) + 0.0721750 * Math.pow(b / 255, 2.4);
  }
  function apcaLc(fg, bg) {
    let yTxt = srgbToY(fg);
    let yBg = srgbToY(bg);
    if (yTxt < 0.022) yTxt += Math.pow(0.022 - yTxt, 1.414);
    if (yBg < 0.022) yBg += Math.pow(0.022 - yBg, 1.414);
    if (Math.abs(yBg - yTxt) < 0.0005) return 0;
    let sapc;
    if (yBg > yTxt) {
      sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * 1.14;
      return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
    } else {
      sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * 1.14;
      return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
    }
  }

  function isHighChroma(rgb) {
    if (!rgb || rgb.a < 0.35) return false;
    const max = Math.max(rgb.r, rgb.g, rgb.b);
    const min = Math.min(rgb.r, rgb.g, rgb.b);
    return (max - min) > 100 && max > 140;
  }

  function rectOverlapArea(a, b) {
    const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return x * y;
  }

  function isVisible(el, rect, st) {
    if (rect.width <= 0.5 || rect.height <= 0.5) return false;
    if (st.visibility === 'hidden' || st.display === 'none' || parseFloat(st.opacity) < 0.05) return false;
    return true;
  }

  function isVisuallyPainted(el, st) {
    const tag = el.tagName;
    if (tag === 'IMG' || tag === 'SVG' || tag === 'CANVAS' || tag === 'VIDEO' || tag === 'IFRAME') return true;
    if (el instanceof SVGElement) return true;
    const bg = parseColor(st.backgroundColor);
    if (bg && bg.a >= 0.12) return true;
    if (st.backgroundImage && st.backgroundImage !== 'none') return true;
    return false;
  }

  // Detect compact fixed/sticky viewport edge chrome (top navbar, bottom status bar, tabbar)
  // so normal scrolling document content passing behind persistent shell chrome is not misflagged as an overlap.
  const fixedChromeCache = new WeakMap();
  function getFixedChromeRoot(el) {
    let cur = el;
    const trail = [];
    let found = null;
    while (cur && cur !== body && cur !== document.documentElement) {
      if (fixedChromeCache.has(cur)) {
        found = fixedChromeCache.get(cur);
        break;
      }
      trail.push(cur);
      const cst = getComputedStyle(cur);
      if (cst.position === 'fixed' || cst.position === 'sticky') {
        const cr = cur.getBoundingClientRect();
        const isEdgeBar = cr.height > 0 && cr.height <= 96 && cr.width >= vw * 0.45 && (cr.top <= 16 || cr.bottom >= vh - 16);
        const isLandmarkBar = (cur.tagName === 'HEADER' || cur.tagName === 'FOOTER' || cur.tagName === 'NAV') && cr.height > 0 && cr.height <= 120;
        if (isEdgeBar || isLandmarkBar) {
          found = cur;
          break;
        }
      }
      cur = cur.parentElement;
    }
    for (const node of trail) fixedChromeCache.set(node, found);
    return found;
  }

  // Detect intentional vertical clipping shells (app-shell scroll frame, masked fade list, marquee/ticker/animated track)
  function isIntentionalVerticalClip(anc, el, ast, ar) {
    // 1. Page-level / app-shell viewport container (e.g. h-screen flex column between header & footer bar)
    if (ar.height >= vh * 0.65) return true;
    // 2. Mask-gradient fade container (deliberate top/bottom scroll/marquee fade)
    const mask = (ast.maskImage && ast.maskImage !== 'none') ? ast.maskImage : (ast.webkitMaskImage && ast.webkitMaskImage !== 'none' ? ast.webkitMaskImage : '');
    if (mask.includes('gradient')) return true;
    // 3. Explicit marquee/carousel/ticker/feed semantics with vertical scroll overflow
    const role = (anc.getAttribute('role') || '').toLowerCase();
    const cls = typeof anc.className === 'string' ? anc.className : '';
    if ((role === 'marquee' || /marquee|ticker|carousel|swiper|slider/i.test(cls)) && anc.scrollHeight > anc.clientHeight + 4) return true;
    // 4. Running CSS animation or non-zero vertical translation inside the clipped container (vertical marquee/ticker)
    let cur = el;
    while (cur && cur !== anc.parentElement && cur !== body) {
      const cst = getComputedStyle(cur);
      if (cst.animationName && cst.animationName !== 'none') return true;
      if (typeof cur.getAnimations === 'function') {
        const anims = cur.getAnimations();
        if (anims && anims.some((a) => a.playState === 'running')) return true;
      }
      if (cur !== anc && cst.transform && cst.transform !== 'none') {
        const m2d = cst.transform.match(/^matrix\\(([^)]+)\\)$/);
        if (m2d) {
          const parts = m2d[1].split(',').map(Number);
          if (Math.abs(parts[5] || 0) > 4 && anc.scrollHeight > anc.clientHeight + 4) return true;
        }
        const m3d = cst.transform.match(/^matrix3d\\(([^)]+)\\)$/);
        if (m3d) {
          const parts = m3d[1].split(',').map(Number);
          if (Math.abs(parts[13] || 0) > 4 && anc.scrollHeight > anc.clientHeight + 4) return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function lowestCommonAncestor(a, b) {
    const ancestors = new Set();
    let cur = a;
    while (cur) {
      ancestors.add(cur);
      cur = cur.parentElement;
    }
    cur = b;
    while (cur) {
      if (ancestors.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function effectiveZIndex(el) {
    let cur = el;
    let best = 0;
    while (cur && cur !== body && cur !== document.documentElement) {
      const cst = getComputedStyle(cur);
      const z = parseInt(cst.zIndex, 10);
      if (Number.isFinite(z) && z !== 0) {
        best = z;
        break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  // Intersect a DOM rect with all clipping/scrolling ancestors so pixels visually clipped by
  // overflow:hidden/clip/auto/scroll containers (app-shell <main>, marquees, scroll areas)
  // never produce phantom overlaps against sibling sections or fixed/flex footer bars.
  function clipRectToAncestors(el, rawRect) {
    let left = Math.max(0, rawRect.left);
    let top = Math.max(0, rawRect.top);
    let right = Math.min(vw, rawRect.right);
    let bottom = Math.min(vh, rawRect.bottom);
    let anc = el.parentElement;
    while (anc && anc !== document.documentElement) {
      const ast = getComputedStyle(anc);
      const clipsX = ast.overflowX === 'hidden' || ast.overflowX === 'clip' || ast.overflowX === 'auto' || ast.overflowX === 'scroll';
      const clipsY = ast.overflowY === 'hidden' || ast.overflowY === 'clip' || ast.overflowY === 'auto' || ast.overflowY === 'scroll';
      if (clipsX || clipsY) {
        const ar = anc.getBoundingClientRect();
        if (clipsX) {
          left = Math.max(left, ar.left);
          right = Math.min(right, ar.right);
        }
        if (clipsY) {
          top = Math.max(top, ar.top);
          bottom = Math.min(bottom, ar.bottom);
        }
        if (right <= left || bottom <= top) return null;
      }
      anc = anc.parentElement;
    }
    const width = right - left;
    const height = bottom - top;
    if (width <= 2 || height <= 2) return null;
    return { left, top, right, bottom, width, height };
  }

  const h1 = document.querySelector('h1');
  const h1Rect = h1 ? h1.getBoundingClientRect() : null;
  const h1Style = h1 ? getComputedStyle(h1) : null;
  const viewportMeta = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';

  // Primary rail: prefer <main> landmark directly when it forms the content column,
  // avoiding nested repeated cards/asides outvoting the actual page container
  let primaryRail = null;
  const mainEl = document.querySelector('main');
  if (vw >= 900 && mainEl) {
    const mr = mainEl.getBoundingClientRect();
    const ms = getComputedStyle(mainEl);
    if (isVisible(mainEl, mr, ms) && mr.width >= vw * 0.45 && mr.width <= vw * 0.98) {
      primaryRail = { left: Math.round(mr.left), width: Math.round(mr.width), source: 'main' };
    }
  }

  // Cognitive density & breathing-space metrics (40x25 occupancy grid over opening viewport)
  const GRID_COLS = 40;
  const GRID_ROWS = 25;
  const occGrid = new Uint8Array(GRID_COLS * GRID_ROWS);
  function markRectOccupied(r) {
    const x0 = Math.max(0, Math.floor((r.left / vw) * GRID_COLS));
    const x1 = Math.min(GRID_COLS - 1, Math.floor((r.right / vw) * GRID_COLS));
    const y0 = Math.max(0, Math.floor((r.top / vh) * GRID_ROWS));
    const y1 = Math.min(GRID_ROWS - 1, Math.floor((r.bottom / vh) * GRID_ROWS));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) occGrid[y * GRID_COLS + x] = 1;
    }
  }
  let foldTextChars = 0;
  let foldTextBlocks = 0;
  let totalPageChars = 0;
  const mainChildrenFold = new Set();
  const sectionHost = mainEl || body;
  for (const child of Array.from(sectionHost.children)) {
    const cr = child.getBoundingClientRect();
    const cst = getComputedStyle(child);
    if (!isVisible(child, cr, cst)) continue;
    const visH = Math.min(cr.bottom, vh) - Math.max(cr.top, 0);
    if (visH > 40) mainChildrenFold.add(child);
  }

  const fontFamilies = new Set();
  const fontSizesAll = new Map();
  const fontSizesFold = new Map();
  const tinyTextFold = [];
  const clippedTextFold = [];
  const apcaLowContrastFold = [];
  const smallTouchTargetsFold = [];
  const colorSchemeBleedFold = [];
  const railBuckets = new Map();
  const textLeafBoxesFold = [];
  const passthroughOverlaysFold = [];
  const foregroundMediaFold = [];
  let borderedBoxesFold = 0;
  let accentElsFold = 0;
  let numericTextCount = 0;
  let tabularNumsCount = 0;
  const brokenImages = [];
  const seenClipped = new Set();

  // Scan whole document.body (including header, nav, sticky/fixed bars, main, footer)
  const allEls = Array.from(body.querySelectorAll('*'));
  for (const el of allEls) {
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'NOSCRIPT') continue;
    const rect = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (!isVisible(el, rect, st)) continue;

    if (el.tagName === 'IMG' && el.complete && el.naturalWidth === 0) {
      brokenImages.push(el.getAttribute('src') || '(no src)');
    }

    const inFold = rect.top < vh && rect.bottom > 0 && rect.right > 0 && rect.left < vw;

    if (!primaryRail && vw >= 900 && rect.width >= vw * 0.55 && rect.width <= vw * 0.96 && rect.left >= 16 && rect.height >= 40) {
      const key = Math.round(rect.left) + ':' + Math.round(rect.width);
      railBuckets.set(key, (railBuckets.get(key) || 0) + 1);
    }

    // Native control color-scheme bleed detection:
    // A native-rendered input/select/textarea on a light surface without pinned light color-scheme
    // bleeds into solid dark blocks under dark OS/host themes (and vice-versa on dark surfaces).
    if (inFold && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      const isNativeRendered = (st.appearance || st.webkitAppearance || 'auto') !== 'none';
      if (isNativeRendered && type !== 'hidden') {
        const bg = effectiveBg(el);
        const bgLum = (0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b) / 255;
        const cs = (st.colorScheme || 'normal').trim().toLowerCase();
        const pinnedLight = cs === 'light' || cs === 'only light' || cs === 'light only';
        const pinnedDark = cs === 'dark' || cs === 'only dark' || cs === 'dark only';
        if (bgLum >= 0.72 && !pinnedLight) {
          colorSchemeBleedFold.push({
            kind: 'light-surface-dark-host-bleed',
            tag: el.tagName + (type ? '[type=' + type + ']' : ''),
            colorScheme: cs,
            bg: 'rgb(' + bg.r + ',' + bg.g + ',' + bg.b + ')',
          });
        } else if (bgLum <= 0.22 && !pinnedDark) {
          colorSchemeBleedFold.push({
            kind: 'dark-surface-light-host-bleed',
            tag: el.tagName + (type ? '[type=' + type + ']' : ''),
            colorScheme: cs,
            bg: 'rgb(' + bg.r + ',' + bg.g + ',' + bg.b + ')',
          });
        }
      }
    }

    // Mobile touch target check (WCAG 2.2 24x24 hard minimum across whole fold incl. header/nav)
    if (isMobileVw && inFold && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'INPUT' || el.getAttribute('role') === 'button')) {
      const isInlineLink = el.tagName === 'A' && st.display === 'inline';
      if (!isInlineLink && (rect.width < 24 || rect.height < 24)) {
        smallTouchTargetsFold.push({
          tag: el.tagName,
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 28),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        });
      }
    }

    // Check clipping ancestor for any element with direct text
    const directTextNodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    const directText = directTextNodes.map((n) => n.textContent.trim()).join(' ').trim();

    if (directText.length > 0) {
      totalPageChars += directText.length;
      const ff = st.fontFamily.split(',')[0].replace(/['"]/g, '').trim();
      if (ff) fontFamilies.add(ff);
      const fsPx = Math.round(parseFloat(st.fontSize) * 2) / 2;
      fontSizesAll.set(fsPx, (fontSizesAll.get(fsPx) || 0) + 1);

      if (/\\d/.test(directText) && /^[\\d\\s.,$%¥€£:+\\-/A-Za-z]+$/.test(directText)) {
        numericTextCount++;
        if ((st.fontVariantNumeric || '').includes('tabular-nums') || (st.fontFeatureSettings || '').includes('tnum')) {
          tabularNumsCount++;
        }
      }

      if (inFold) {
        foldTextChars += directText.length;
        foldTextBlocks++;
        fontSizesFold.set(fsPx, (fontSizesFold.get(fsPx) || 0) + 1);
        if (fsPx < 12) {
          tinyTextFold.push({ text: directText.slice(0, 32), size: fsPx });
        }

        // Self or ancestor clipping (horizontal OR vertical overflow hidden/clip)
        if (!seenClipped.has(el)) {
          if (el.scrollWidth > el.clientWidth + 2 && (st.overflowX === 'hidden' || st.overflowX === 'clip')) {
            seenClipped.add(el);
            const hasEllipsis = st.textOverflow === 'ellipsis';
            const semanticTailRisk = hasEllipsis && (
              /\\d/.test(directText) ||
              /[()（）\\[\\]]/.test(directText) ||
              /\\.[a-zA-Z0-9]{2,6}$/.test(directText)
            );
            clippedTextFold.push({
              kind: semanticTailRisk ? 'ellipsis-semantic-tail' : (hasEllipsis ? 'self-ellipsis' : 'self-x'),
              text: directText.slice(0, 48),
              clientW: Math.round(el.clientWidth),
              scrollW: Math.round(el.scrollWidth),
            });
          } else {
            // Check every direct text node rect against any clipping ancestor
            for (const tn of directTextNodes) {
              const range = document.createRange();
              range.selectNodeContents(tn);
              const tr = range.getBoundingClientRect();
              if (tr.width <= 1 || tr.height <= 1) continue;
              let anc = el;
              let foundClip = false;
              while (anc && anc !== body) {
                const ast = getComputedStyle(anc);
                const clipX = ast.overflowX === 'hidden' || ast.overflowX === 'clip';
                const clipY = ast.overflowY === 'hidden' || ast.overflowY === 'clip';
                if (clipX || clipY) {
                  const ar = anc.getBoundingClientRect();
                  const overflowRight = clipX && tr.right > ar.right + 2;
                  const overflowLeft = clipX && tr.left < ar.left - 2;
                  const overflowBottom = clipY && tr.bottom > ar.bottom + 2;
                  const overflowTop = clipY && tr.top < ar.top - 2;
                  const isHorizClip = overflowRight || overflowLeft;
                  const isVertClip = (overflowBottom || overflowTop) && !isIntentionalVerticalClip(anc, el, ast, ar);
                  if (isHorizClip || isVertClip) {
                    seenClipped.add(el);
                    clippedTextFold.push({
                      kind: isVertClip ? 'ancestor-y' : 'ancestor-x',
                      text: tn.textContent.trim().slice(0, 36),
                      textRect: { h: Math.round(tr.height), bottom: Math.round(tr.bottom) },
                      clipRect: { h: Math.round(ar.height), bottom: Math.round(ar.bottom) },
                    });
                    foundClip = true;
                    break;
                  }
                }
                anc = anc.parentElement;
              }
              if (foundClip) break;
            }
          }
        }

        // True alpha-composited CSS Color 4 APCA check (WCAG/APCA exempts disabled controls)
        const isDisabledControl = Boolean(
          el.matches?.(':disabled, [aria-disabled="true"]') ||
          el.closest?.('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]')
        );
        const rawFg = parseColor(st.color);
        if (!isDisabledControl && rawFg && rawFg.a > 0.05 && st.webkitBackgroundClip !== 'text') {
          const bg = effectiveBg(el);
          const op = parseFloat(st.opacity);
          const fgAlpha = Number.isFinite(op) ? rawFg.a * op : rawFg.a;
          const fg = compositeOver({ r: rawFg.r, g: rawFg.g, b: rawFg.b, a: fgAlpha }, bg);
          const lc = Math.round(Math.abs(apcaLc(fg, bg)) * 10) / 10;
          const weight = parseInt(st.fontWeight, 10) || 400;
          const minLc = (fsPx >= 24 || (fsPx >= 18 && weight >= 600)) ? 45 : 60;
          if (lc < minLc && directText.length >= 2) {
            apcaLowContrastFold.push({
              text: directText.slice(0, 28),
              size: fsPx,
              weight,
              lc,
              minLc,
              fg: 'rgb(' + fg.r + ',' + fg.g + ',' + fg.b + ')',
              bg: 'rgb(' + bg.r + ',' + bg.g + ',' + bg.b + ')',
            });
          }
        }

        if (textLeafBoxesFold.length < 200) {
          for (const tn of directTextNodes) {
            const range = document.createRange();
            range.selectNodeContents(tn);
            const rawR = range.getBoundingClientRect();
            const r = clipRectToAncestors(el, rawR);
            if (r) {
              markRectOccupied(r);
              const interactiveEl = el.closest('button, a, input, select, textarea, [role="button"]');
              const ir = interactiveEl ? clipRectToAncestors(interactiveEl, interactiveEl.getBoundingClientRect()) : null;
              textLeafBoxesFold.push({
                el,
                text: tn.textContent.trim().slice(0, 28),
                rect: r,
                isInteractive: Boolean(interactiveEl),
                interactiveEl,
                interactiveRect: ir,
              });
              break;
            }
          }
        }
      }
    }

    if (inFold) {
      if (el.tagName === 'IMG' || el.tagName === 'SVG' || el.tagName === 'CANVAS' || el.tagName === 'VIDEO' || el.tagName === 'BUTTON' || el.tagName === 'INPUT') {
        if (rect.width <= vw * 0.92 && rect.height <= vh * 0.92) markRectOccupied(rect);
      }
      const bw = parseFloat(st.borderTopWidth) + parseFloat(st.borderBottomWidth) + parseFloat(st.borderLeftWidth) + parseFloat(st.borderRightWidth);
      const bc = parseColor(st.borderTopColor);
      if (bw >= 3 && bc && bc.a > 0.06 && rect.width > 40 && rect.height > 20) {
        borderedBoxesFold++;
      }
      const bgRgb = parseColor(st.backgroundColor);
      const fgRgb = parseColor(st.color);
      if (isHighChroma(bgRgb) || (directText.length > 0 && isHighChroma(fgRgb))) {
        accentElsFold++;
      }

      // Track foreground painted media (IMG/CANVAS/VIDEO/top-level SVG) that can visually collide
      // with sibling text/buttons even when pointer-events:none is inherited or z-index is auto.
      const isTopMedia = el.tagName === 'IMG' || el.tagName === 'CANVAS' || el.tagName === 'VIDEO' || (el.tagName === 'SVG' && !(el.parentElement instanceof SVGElement));
      const visMediaRect = isTopMedia ? clipRectToAncestors(el, rect) : null;
      if (isTopMedia && visMediaRect && visMediaRect.width >= 32 && visMediaRect.height >= 32 && parseFloat(st.opacity) >= 0.25) {
        const isFullBackdrop = rect.width >= vw * 0.85 && rect.height >= vh * 0.45;
        const z = effectiveZIndex(el);
        const isPassthrough = st.pointerEvents === 'none';
        if (!isFullBackdrop && z >= 0 && foregroundMediaFold.length < 60) {
          let label = el.getAttribute('alt') || el.getAttribute('aria-label') || '';
          if (!label && el.tagName === 'IMG') {
            const src = el.getAttribute('src') || '';
            const clean = src.split('?')[0].split('#')[0];
            label = clean.slice(clean.lastIndexOf('/') + 1) || 'IMG';
          }
          if (!label) label = el.tagName;
          foregroundMediaFold.push({
            el,
            tag: el.tagName,
            label: String(label).slice(0, 32),
            rect: visMediaRect,
            z,
            passthrough: isPassthrough,
          });
        }
      } else if (!isTopMedia && st.pointerEvents === 'none' && (st.position === 'fixed' || st.position === 'absolute') && isVisuallyPainted(el, st)) {
        // Track non-media pointer-events:none visually painted overlays (e.g. gradient/solid DIV masks)
        const visOvRect = clipRectToAncestors(el, rect);
        const isFullBackdrop = rect.width >= vw * 0.75 && rect.height >= vh * 0.45 && effectiveZIndex(el) <= 0;
        if (visOvRect && !isFullBackdrop && visOvRect.width >= 20 && visOvRect.height >= 20 && passthroughOverlaysFold.length < 40) {
          passthroughOverlaysFold.push({
            el,
            label: el.getAttribute('alt') || el.getAttribute('aria-label') || el.tagName,
            rect: visOvRect,
            z: effectiveZIndex(el),
          });
        }
      }
    }
  }

  // Geometric text-to-text collisions
  const overlapsFold = [];
  const seenOcclusion = new Set();
  for (let i = 0; i < textLeafBoxesFold.length; i++) {
    const a = textLeafBoxesFold[i];
    const ca = getFixedChromeRoot(a.el);
    for (let j = i + 1; j < textLeafBoxesFold.length; j++) {
      const b = textLeafBoxesFold[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const cb = getFixedChromeRoot(b.el);
      // Skip expected occlusion between fixed/sticky viewport chrome and normal scrolling flow
      if ((ca && !cb) || (!ca && cb)) continue;
      const area = rectOverlapArea(a.rect, b.rect);
      const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
      if (area > 8 && area / minArea > 0.15) {
        overlapsFold.push({
          kind: 'text-text',
          a: a.text,
          b: b.text,
          overlapPct: Math.round((area / minArea) * 100),
        });
      }
    }
  }

  // Compositor-verified occlusion using document.elementsFromPoint (zero z-index guesswork!)
  for (const t of textLeafBoxesFold) {
    const r = t.rect;
    if (r.right <= 0 || r.left >= vw || r.bottom <= 0 || r.top >= vh) continue;
    const ct = getFixedChromeRoot(t.el);
    const cy = Math.min(vh - 1, Math.max(0, (r.top + r.bottom) / 2));
    const xs = [
      Math.min(vw - 1, Math.max(0, r.left + r.width * 0.25)),
      Math.min(vw - 1, Math.max(0, r.left + r.width * 0.5)),
      Math.min(vw - 1, Math.max(0, r.left + r.width * 0.75)),
    ];
    for (const cx of xs) {
      const stack = document.elementsFromPoint(cx, cy);
      let blockedBy = null;
      for (const hit of stack) {
        if (hit === t.el || t.el.contains(hit) || hit.contains(t.el)) break;
        const hst = getComputedStyle(hit);
        if (!isVisuallyPainted(hit, hst)) continue;
        // Skip transparent or negligible wrappers
        if (parseFloat(hst.opacity) < 0.08) continue;
        // Skip normal scrolling text passing under fixed/sticky viewport chrome
        if (!ct && getFixedChromeRoot(hit)) continue;
        blockedBy = hit;
        break;
      }
      if (blockedBy) {
        const key = blockedBy.tagName + ':' + t.text;
        if (!seenOcclusion.has(key)) {
          seenOcclusion.add(key);
          const br = blockedBy.getBoundingClientRect();
          const area = rectOverlapArea(br, r);
          overlapsFold.push({
            kind: 'occluded-by-top-layer',
            blocker: blockedBy.getAttribute('alt') || blockedBy.getAttribute('aria-label') || blockedBy.tagName,
            text: t.text,
            interactive: t.isInteractive,
            overlapPct: Math.round((area / Math.max(1, r.width * r.height)) * 100),
          });
        }
        break;
      }
    }

    // Fallback check specifically for pointer-events:none painted overlays with positive z-index
    for (const ov of passthroughOverlaysFold) {
      if (ov.el.contains(t.el) || t.el.contains(ov.el)) continue;
      if (ov.z <= 0) continue;
      const cov = getFixedChromeRoot(ov.el);
      if ((ct && !cov) || (!ct && cov)) continue;
      const area = rectOverlapArea(ov.rect, r);
      const pct = Math.round((area / Math.max(1, r.width * r.height)) * 100);
      if (area > 12 && pct > 12) {
        const key = 'pe:' + ov.label + ':' + t.text;
        if (!seenOcclusion.has(key)) {
          seenOcclusion.add(key);
          overlapsFold.push({
            kind: 'passthrough-overlay',
            blocker: String(ov.label).slice(0, 32),
            text: t.text,
            interactive: t.isInteractive,
            overlapPct: pct,
          });
        }
      }
    }

    // Visual media overlap check: catches pointer-events:none (including inherited) or positioned/transformed
    // foreground IMG/CANVAS/SVG graphics colliding with text or interactive controls in a different subtree.
    const tZ = effectiveZIndex(t.el);
    for (const m of foregroundMediaFold) {
      if (m.el.contains(t.el) || t.el.contains(m.el)) continue;
      if (t.interactiveEl && t.interactiveEl.contains(m.el)) continue;
      const cm = getFixedChromeRoot(m.el);
      if ((ct && !cm) || (!ct && cm)) continue;
      // Compute overlap against text box (and interactive control box if clickable)
      const textArea = rectOverlapArea(m.rect, r);
      const textPct = Math.round((textArea / Math.max(1, r.width * r.height)) * 100);
      const ctrlArea = t.interactiveRect ? rectOverlapArea(m.rect, t.interactiveRect) : 0;
      const ctrlPct = t.interactiveRect ? Math.round((ctrlArea / Math.max(1, t.interactiveRect.width * t.interactiveRect.height)) * 100) : 0;
      const pct = Math.max(textPct, ctrlPct);
      if (Math.max(textArea, ctrlArea) <= 16 || pct < 15) continue;

      // Exclude deliberate card/section background images that fill >= 70% of the shared container
      const lca = lowestCommonAncestor(m.el, t.el);
      if (lca && lca !== body && lca !== document.documentElement) {
        const lr = lca.getBoundingClientRect();
        const fillsContainer = lr.width > 0 && lr.height > 0 && m.rect.width >= lr.width * 0.7 && m.rect.height >= lr.height * 0.7;
        if (fillsContainer) continue;
      }

      // Trigger if media is pointer-events:none (invisible to elementsFromPoint) OR paints above/on-same-layer as target
      const paintsAfter = Boolean(t.el.compareDocumentPosition(m.el) & Node.DOCUMENT_POSITION_FOLLOWING);
      const isForegroundCollision = m.passthrough || m.z > tZ || (m.z === tZ && paintsAfter);
      if (!isForegroundCollision) continue;

      const key = 'img:' + m.label + ':' + t.text;
      if (!seenOcclusion.has(key)) {
        seenOcclusion.add(key);
        overlapsFold.push({
          kind: 'visual-img-overlap',
          blocker: m.label,
          text: t.text,
          interactive: t.isInteractive,
          overlapPct: pct,
        });
      }
    }
  }

  const sortedSizesAll = Array.from(fontSizesAll.keys()).sort((a, b) => a - b);
  const sortedSizesFold = Array.from(fontSizesFold.keys()).sort((a, b) => a - b);
  const fragmentedSizePairs = [];
  for (let i = 1; i < sortedSizesAll.length; i++) {
    const diff = Math.round((sortedSizesAll[i] - sortedSizesAll[i - 1]) * 10) / 10;
    if (diff > 0 && diff <= 1.5 && sortedSizesAll[i] >= 11) {
      fragmentedSizePairs.push([sortedSizesAll[i - 1], sortedSizesAll[i]]);
    }
  }

  if (!primaryRail && railBuckets.size > 0) {
    const top = Array.from(railBuckets.entries()).sort((a, b) => b[1] - a[1])[0];
    const [left, width] = top[0].split(':').map(Number);
    primaryRail = { left, width, source: 'fallback-bucket' };
  }

  const blockingDialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'))
    .filter((d) => {
      const r = d.getBoundingClientRect();
      const s = getComputedStyle(d);
      return r.width > 120 && r.height > 100 && s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.1;
    })
    .map((d) => (d.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 60));

  let occCells = 0;
  for (let i = 0; i < occGrid.length; i++) occCells += occGrid[i];
  const foldQuietPct = Math.round(((occGrid.length - occCells) / occGrid.length) * 100);

  return {
    viewport: { width: vw, height: vh },
    viewportFitCover: viewportMeta.includes('viewport-fit=cover'),
    scrollHeight: document.documentElement.scrollHeight,
    hOverflow,
    foldTextChars,
    foldTextBlocks,
    foldQuietPct,
    foldSections: mainChildrenFold.size,
    totalPageChars,
    h1: h1 && h1Rect && h1Style ? {
      text: h1.innerText.trim().replace(/\\s+/g, ' ').slice(0, 60),
      left: Math.round(h1Rect.left),
      top: Math.round(h1Rect.top),
      fontSize: parseFloat(h1Style.fontSize),
      lineHeight: parseFloat(h1Style.lineHeight),
    } : null,
    primaryRail,
    fontFamilies: Array.from(fontFamilies),
    distinctFontSizesAll: sortedSizesAll,
    distinctFontSizesFold: sortedSizesFold,
    fragmentedSizePairs,
    tinyTextFoldCount: tinyTextFold.length,
    tinyTextFoldSamples: tinyTextFold.slice(0, 6),
    tabularNumsRatio: numericTextCount > 0 ? Math.round((tabularNumsCount / numericTextCount) * 100) / 100 : null,
    borderedBoxesFold,
    accentElsFold,
    clippedTextFoldCount: clippedTextFold.length,
    clippedTextFoldSamples: clippedTextFold.slice(0, 8),
    overlapsFoldCount: overlapsFold.length,
    overlapsFoldSamples: overlapsFold.slice(0, 10),
    smallTouchTargetsFoldCount: smallTouchTargetsFold.length,
    smallTouchTargetsFoldSamples: smallTouchTargetsFold.slice(0, 8),
    apcaLowContrastFoldCount: apcaLowContrastFold.length,
    apcaLowContrastFoldSamples: apcaLowContrastFold.slice(0, 10),
    colorSchemeBleedFoldCount: colorSchemeBleedFold.length,
    colorSchemeBleedFoldSamples: colorSchemeBleedFold.slice(0, 8),
    brokenImagesCount: brokenImages.length,
    brokenImagesSamples: brokenImages.slice(0, 5),
    blockingDialogs,
  };
})()`;

async function applyViewportAndMeasure(cdp, sessionId, vp, capture, slug, opts) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.dpr,
    mobile: vp.mobile,
  }, sessionId);
  await cdp.send('Runtime.evaluate', {
    expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
    awaitPromise: true,
  }, sessionId).catch(() => {});

  const evalRes = await cdp.send('Runtime.evaluate', {
    expression: AUDIT_EXPRESSION,
    returnByValue: true,
  }, sessionId);
  const metrics = evalRes?.result?.value || {};
  let screenshots = null;

  if (capture) {
    const foldPath = path.join(opts.out, `${slug}-${vp.width}x${vp.height}-fold.png`);
    const foldShot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(foldPath, Buffer.from(foldShot.data, 'base64'));
    screenshots = { fold: foldPath };

    if (opts.full) {
      const fullPath = path.join(opts.out, `${slug}-${vp.width}x${vp.height}-full.png`);
      const fullShot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
      }, sessionId);
      fs.writeFileSync(fullPath, Buffer.from(fullShot.data, 'base64'));
      screenshots.full = fullPath;
    }
  }

  return { metrics, screenshots };
}

async function openAuditedTab(cdp, urlStr, vp, opts) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const consoleErrors = [];
  let mainFrameId = null;
  let httpStatus = null;
  let loadError = null;
  let loadTimedOut = false;

  const offConsole = cdp.on('Runtime.consoleAPICalled', (params, sid) => {
    if (sid === sessionId && params.type === 'error') {
      const txt = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(txt.slice(0, 140));
    }
  });
  const offException = cdp.on('Runtime.exceptionThrown', (params, sid) => {
    if (sid === sessionId) {
      consoleErrors.push((params.exceptionDetails?.text || 'Uncaught exception').slice(0, 140));
    }
  });
  const offResponse = cdp.on('Network.responseReceived', (params, sid) => {
    if (sid === sessionId && params.type === 'Document' && (!mainFrameId || params.frameId === mainFrameId)) {
      httpStatus = params.response?.status ?? null;
    }
  });
  const offFail = cdp.on('Network.loadingFailed', (params, sid) => {
    if (sid === sessionId && params.type === 'Document') {
      loadError = params.errorText || 'Document loading failed';
    }
  });

  const close = async () => {
    offConsole();
    offException();
    offResponse();
    offFail();
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  };

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Network.setExtraHTTPHeaders', {
    headers: { 'Accept-Language': opts.locale },
  }, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.dpr,
    mobile: vp.mobile,
  }, sessionId);
  if (opts.colorScheme) {
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: opts.colorScheme }],
    }, sessionId);
  }

  const loadDone = new Promise((resolve) => {
    let timer;
    const finish = (timedOut) => {
      clearTimeout(timer);
      off();
      if (timedOut) loadTimedOut = true;
      resolve();
    };
    const off = cdp.on('Page.loadEventFired', (_p, sid) => {
      if (sid === sessionId) finish(false);
    });
    timer = setTimeout(() => finish(true), opts.timeout);
    timer.unref();
  });

  const navRes = await cdp.send('Page.navigate', { url: urlStr }, sessionId);
  mainFrameId = navRes?.frameId || null;
  if (navRes?.errorText) loadError = navRes.errorText;
  await loadDone;
  if (opts.wait > 0) await new Promise((r) => setTimeout(r, opts.wait));

  // Sync common root theme hooks when --color-scheme is explicitly requested
  if (opts.colorScheme) {
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const mode = ${JSON.stringify(opts.colorScheme)};
        const opp = mode === 'dark' ? 'light' : 'dark';
        const root = document.documentElement;
        root.classList.remove(opp);
        root.classList.add(mode);
        if (root.hasAttribute('data-theme') || document.body?.hasAttribute('data-theme')) {
          root.setAttribute('data-theme', mode);
        }
        root.style.colorScheme = mode;
      })()`,
    }, sessionId).catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
  }

  // Execute optional post-load --click interactions (modals, drawers, tabs)
  const clickResults = [];
  if (opts.clicks.length > 0) {
    for (const sel of opts.clicks) {
      const clickEval = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const sel = ${JSON.stringify(sel)};
          let target = null;
          if (sel.startsWith('text=')) {
            const needle = sel.slice(5).trim().toLowerCase();
            const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"], label'));
            target = candidates.find((el) => {
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              if (r.width <= 0 || r.height <= 0 || s.display === 'none' || s.visibility === 'hidden') return false;
              return (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase().includes(needle);
            }) || null;
          } else {
            try { target = document.querySelector(sel); } catch { return { selector: sel, matched: false, error: 'invalid selector' }; }
          }
          if (!target) return { selector: sel, matched: false };
          target.scrollIntoView({ block: 'center', inline: 'center' });
          target.click();
          return {
            selector: sel,
            matched: true,
            tag: target.tagName,
            text: (target.innerText || target.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 40),
          };
        })()`,
        returnByValue: true,
      }, sessionId).catch((e) => ({ result: { value: { selector: sel, matched: false, error: e.message } } }));
      clickResults.push(clickEval?.result?.value || { selector: sel, matched: false });
      if (opts.clickWait > 0) await new Promise((r) => setTimeout(r, opts.clickWait));
    }
  }

  if (opts.freezeMotion) {
    await cdp.send('Runtime.evaluate', {
      expression: `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(FREEZE_MOTION_CSS)}; document.head.appendChild(s); })()`,
    }, sessionId).catch(() => {});
  }
  await cdp.send('Runtime.evaluate', {
    expression: 'document.fonts ? document.fonts.ready.then(() => true) : true',
    awaitPromise: true,
  }, sessionId).catch(() => {});

  return {
    sessionId,
    close,
    getLoadMeta: () => ({
      httpStatus,
      loadError,
      loadTimedOut,
      colorScheme: opts.colorScheme,
      clicks: clickResults,
      consoleErrorsCount: consoleErrors.length,
      consoleErrorsSamples: consoleErrors.slice(0, 5),
    }),
  };
}

async function auditUrl(cdp, urlStr, slug, opts) {
  const viewports = {};
  const sweepFindings = [];

  // Reuse at most 2 tabs per URL (1 desktop-mounted + 1 mobile-mounted) to preserve
  // initial matchMedia mount fidelity while avoiding redundant reloads across viewports.
  const groups = [
    { mobile: false, vps: opts.viewports.filter((v) => !v.mobile) },
    { mobile: true, vps: opts.viewports.filter((v) => v.mobile) },
  ].filter((g) => g.vps.length > 0);

  let sweepShotsTaken = 0;
  const runSweepOnTab = async (sessionId, widths) => {
    let prevOverflow = 0;
    let prevSig = '';
    for (const sw of widths) {
      const svp = resolveViewport(sw);
      const { metrics: sm } = await applyViewportAndMeasure(cdp, sessionId, svp, false, slug, opts);
      const hasBreak = sm.hOverflow > 0 || sm.overlapsFoldCount > 0 || sm.clippedTextFoldCount > 0 || sm.smallTouchTargetsFoldCount > 0;
      if (hasBreak) {
        const sig = `${sm.hOverflow > 0 ? 1 : 0}:${sm.overlapsFoldCount > 0 ? 1 : 0}:${sm.clippedTextFoldCount > 0 ? 1 : 0}:${sm.smallTouchTargetsFoldCount > 0 ? 1 : 0}`;
        const isNewIsland = sig !== prevSig;
        const overflowSpiked = sm.hOverflow > 0 && (prevOverflow === 0 || Math.abs(sm.hOverflow - prevOverflow) >= 40);
        let shotPath = null;
        if ((isNewIsland || overflowSpiked) && sweepShotsTaken < 4) {
          shotPath = path.join(opts.out, `${slug}-sweep-break-${svp.width}x${svp.height}.png`);
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
          fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
          sweepShotsTaken++;
        }
        sweepFindings.push({
          width: svp.width,
          height: svp.height,
          hOverflow: sm.hOverflow,
          overlapsFoldCount: sm.overlapsFoldCount,
          clippedTextFoldCount: sm.clippedTextFoldCount,
          smallTouchTargetsFoldCount: sm.smallTouchTargetsFoldCount,
          screenshot: shotPath,
        });
        prevSig = sig;
      } else {
        prevSig = '';
      }
      prevOverflow = sm.hOverflow || 0;
    }
  };

  const allSweepWidths = opts.sweep
    ? Array.from(new Set([...DEFAULT_SWEEP_WIDTHS, ...opts.viewports.map((v) => v.width)])).sort((a, b) => a - b)
    : [];
  const hasMobileGroup = groups.some((g) => g.mobile);
  const hasDesktopGroup = groups.some((g) => !g.mobile);

  for (const group of groups) {
    const tab = await openAuditedTab(cdp, urlStr, group.vps[0], opts);
    try {
      const meta = tab.getLoadMeta();
      for (const vp of group.vps) {
        const res = await applyViewportAndMeasure(cdp, tab.sessionId, vp, true, slug, opts);
        Object.assign(res.metrics, meta);
        viewports[String(vp.width)] = res;
      }
      if (opts.sweep && !meta.loadError && !(meta.httpStatus && meta.httpStatus >= 400)) {
        const sliceWidths = hasMobileGroup && hasDesktopGroup
          ? allSweepWidths.filter((w) => (w <= 500) === group.mobile)
          : allSweepWidths;
        await runSweepOnTab(tab.sessionId, sliceWidths);
      }
    } finally {
      await tab.close();
    }
  }

  sweepFindings.sort((a, b) => a.width - b.width);
  return { url: urlStr, slug, viewports, sweepFindings };
}

function buildCrossRouteComparison(pages, viewports) {
  if (pages.length < 2) return null;
  const byWidth = {};
  for (const vp of viewports) {
    const key = String(vp.width);
    const items = pages.map((p) => ({ url: p.url, m: p.viewports[key]?.metrics })).filter((x) => x.m);
    const rails = items.map((x) => x.m.primaryRail).filter(Boolean);
    const h1Sizes = items.map((x) => x.m.h1?.fontSize).filter((n) => typeof n === 'number');
    const familiesUnion = new Set();
    const sizesUnion = new Set();
    for (const x of items) {
      for (const f of x.m.fontFamilies || []) familiesUnion.add(f);
      for (const s of x.m.distinctFontSizesAll || []) sizesUnion.add(s);
    }

    byWidth[key] = {
      railLeftDriftPx: rails.length >= 2 ? Math.max(...rails.map((r) => r.left)) - Math.min(...rails.map((r) => r.left)) : null,
      railWidthDriftPx: rails.length >= 2 ? Math.max(...rails.map((r) => r.width)) - Math.min(...rails.map((r) => r.width)) : null,
      rails: items.map((x) => ({ url: x.url, rail: x.m.primaryRail, h1Left: x.m.h1?.left ?? null, h1Size: x.m.h1?.fontSize ?? null })),
      h1SizeSpreadPx: h1Sizes.length >= 2 ? Math.max(...h1Sizes) - Math.min(...h1Sizes) : null,
      fontFamiliesUnion: Array.from(familiesUnion),
      distinctFontSizesUnionCount: sizesUnion.size,
    };
  }
  return byWidth;
}

function printHumanSummary(report) {
  console.log(`Visual audit complete -> ${report.outDir}`);
  for (const p of report.pages) {
    console.log(`\n=== ${p.url} ===`);
    for (const [w, vp] of Object.entries(p.viewports)) {
      const m = vp.metrics;
      const flags = [];
      if (m.loadError) flags.push(`LOAD_ERR=${m.loadError}`);
      if (m.loadTimedOut) flags.push('LOAD_TIMEOUT');
      if (m.httpStatus && m.httpStatus >= 400) flags.push(`HTTP_${m.httpStatus}`);
      if (m.hOverflow > 0) flags.push(`OVERFLOW=${m.hOverflow}px`);
      if (m.overlapsFoldCount > 0) flags.push(`OVERLAPS=${m.overlapsFoldCount}`);
      if (m.clippedTextFoldCount > 0) flags.push(`CLIPPED=${m.clippedTextFoldCount}`);
      if (m.smallTouchTargetsFoldCount > 0) flags.push(`SMALL_TOUCH=${m.smallTouchTargetsFoldCount}`);
      if (m.apcaLowContrastFoldCount > 0) flags.push(`LOW_APCA=${m.apcaLowContrastFoldCount}`);
      if (m.colorSchemeBleedFoldCount > 0) flags.push(`SCHEME_BLEED=${m.colorSchemeBleedFoldCount}`);
      if ((m.fragmentedSizePairs || []).length > 0) flags.push(`FRAG_SIZES=${m.fragmentedSizePairs.length}`);
      if (m.brokenImagesCount > 0) flags.push(`BROKEN_IMG=${m.brokenImagesCount}`);
      if ((m.blockingDialogs || []).length > 0) flags.push(`DIALOG=${m.blockingDialogs.length}`);
      if (m.consoleErrorsCount > 0) flags.push(`CONSOLE_ERR=${m.consoleErrorsCount}`);
      if (report.profile === 'showcase') {
        const maxChars = Number(w) >= 900 ? 160 : 140;
        const maxBlocks = Number(w) >= 900 ? 14 : 12;
        if ((m.foldTextChars || 0) > maxChars || (m.foldTextBlocks || 0) > maxBlocks) {
          flags.push(`DENSE_FOLD(${m.foldTextChars}ch/${m.foldTextBlocks}blk)`);
        }
        if (Number(w) >= 900 && (m.foldSections || 0) > 1) {
          flags.push(`MULTI_SEC_FOLD=${m.foldSections}`);
        }
        if ((m.foldQuietPct ?? 100) < 38) {
          flags.push(`LOW_QUIET=${m.foldQuietPct}%`);
        }
      }

      const status = flags.length === 0 ? 'CLEAN' : flags.join(', ');
      const railTxt = m.primaryRail ? `rail=${m.primaryRail.left}px:${m.primaryRail.width}px` : 'rail=n/a';
      const h1Txt = m.h1 ? `h1=${m.h1.fontSize}px@${m.h1.left}px` : 'h1=none';
      console.log(`  [${w}x${m.viewport.height}] ${status} | ${railTxt} | ${h1Txt} | fold=${m.foldTextChars ?? 0}ch/${m.foldTextBlocks ?? 0}blk quiet=${m.foldQuietPct ?? 0}% sec=${m.foldSections ?? 0} | sizes=${(m.distinctFontSizesAll || []).length}`);
      console.log(`         shot: ${vp.screenshots.fold}`);
      if (m.overlapsFoldCount > 0) console.log(`         overlaps: ${JSON.stringify(m.overlapsFoldSamples.slice(0, 4))}`);
      if (m.smallTouchTargetsFoldCount > 0) console.log(`         small_touch: ${JSON.stringify(m.smallTouchTargetsFoldSamples.slice(0, 4))}`);
      if (m.apcaLowContrastFoldCount > 0) console.log(`         low_apca: ${JSON.stringify(m.apcaLowContrastFoldSamples.slice(0, 4))}`);
      if (m.colorSchemeBleedFoldCount > 0) console.log(`         scheme_bleed: ${JSON.stringify(m.colorSchemeBleedFoldSamples.slice(0, 4))}`);
      if (m.clippedTextFoldCount > 0) console.log(`         clipped: ${JSON.stringify(m.clippedTextFoldSamples.slice(0, 4))}`);
      if (Array.isArray(m.clicks) && m.clicks.length > 0) console.log(`         clicks: ${JSON.stringify(m.clicks)}`);
    }
    if (p.sweepFindings && p.sweepFindings.length > 0) {
      // Collapse consecutive identical-signature failures into compact ranges to minimize stdout noise
      const groups = [];
      for (const f of p.sweepFindings) {
        const sig = `${f.hOverflow}:${f.overlapsFoldCount}:${f.clippedTextFoldCount}:${f.smallTouchTargetsFoldCount}`;
        const last = groups[groups.length - 1];
        if (last && last.sig === sig && !f.screenshot) {
          last.endWidth = f.width;
          last.count++;
        } else {
          groups.push({ sig, startWidth: f.width, endWidth: f.width, height: f.height, count: 1, sample: f });
        }
      }
      console.log(`  [fluid sweep: ${p.sweepFindings.length} failing width(s) in ${groups.length} group(s)]`);
      for (const g of groups) {
        const f = g.sample;
        const range = g.count > 1 ? `${g.startWidth}..${g.endWidth}px (${g.count} widths)` : `${f.width}x${f.height}`;
        const shotTxt = f.screenshot ? ` shot=${f.screenshot}` : '';
        console.log(`    -> ${range}: overflow=${f.hOverflow}px overlaps=${f.overlapsFoldCount} clipped=${f.clippedTextFoldCount} smallTouch=${f.smallTouchTargetsFoldCount}${shotTxt}`);
      }
    }
  }
  if (report.crossRouteComparison) {
    console.log('\n=== Cross-Route Drift ===');
    for (const [w, cmp] of Object.entries(report.crossRouteComparison)) {
      const ld = cmp.railLeftDriftPx != null ? `${cmp.railLeftDriftPx}px` : 'n/a';
      const wd = cmp.railWidthDriftPx != null ? `${cmp.railWidthDriftPx}px` : 'n/a';
      const hs = cmp.h1SizeSpreadPx != null ? `${cmp.h1SizeSpreadPx}px` : 'n/a';
      console.log(`  [${w}px] railLeftDrift=${ld} | railWidthDrift=${wd} | h1SizeSpread=${hs} | unionFontSizes=${cmp.distinctFontSizesUnionCount}`);
    }
  }
  console.log(`\nFull report: ${path.join(report.outDir, 'report.json')}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.urls.length === 0) {
    printHelp();
    process.exit(2);
  }

  opts.out = opts.out
    ? path.resolve(opts.out)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'fc-visual-audit-'));
  fs.mkdirSync(opts.out, { recursive: true });

  const chromeCandidates = findChromeCandidates(opts.chrome);
  const chrome = await launchFirstWorkingChrome(chromeCandidates, opts.noSandbox);
  const chromeBin = chrome.chromeBin;
  const cdp = new CDPClient(chrome.wsUrl);

  try {
    await cdp.connect(10000);
    const pages = [];
    for (let i = 0; i < opts.urls.length; i++) {
      const urlStr = opts.urls[i];
      const slug = slugifyUrl(urlStr, i);
      pages.push(await auditUrl(cdp, urlStr, slug, opts));
    }

    const report = {
      generatedAt: new Date().toISOString(),
      chromeBin,
      outDir: opts.out,
      profile: opts.profile,
      colorScheme: opts.colorScheme,
      clicks: opts.clicks,
      viewports: opts.viewports,
      sweepEnabled: opts.sweep,
      pages,
      crossRouteComparison: buildCrossRouteComparison(pages, opts.viewports),
    };

    fs.writeFileSync(path.join(opts.out, 'report.json'), JSON.stringify(report, null, 2));
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHumanSummary(report);
  } finally {
    await cdp.send('Browser.close', {}, undefined, 1500).catch(() => {});
    cdp.close();
    await chrome.cleanup();
  }
}

main().catch((err) => {
  console.error(`visual-audit error: ${err.message}`);
  process.exit(1);
});
