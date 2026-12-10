const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const HTTP_PORT = 8080;   // Localhost for PC Dashboard & OBS Browser Source (no cert warning)
const HTTPS_PORT = 8443;  // LAN HTTPS for iPhone Safari (required for camera access)
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERTS_DIR = path.join(__dirname, 'certs');

function getLanIps() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  const skipPattern = /warp|cloudflare|tailscale|vethernet|wsl|docker|vmware|virtualbox|hamachi|zerotier|loopback/i;

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      let score = 0;
      if (!skipPattern.test(name)) score += 10;
      if (addr.address.startsWith('192.168.')) score += 5;
      else if (addr.address.startsWith('10.')) score += 3;
      if (/wi-?fi|ethernet|wlan/i.test(name)) score += 4;
      candidates.push({ name, address: addr.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function ensureCerts(primaryIp) {
  const keyPath = path.join(CERTS_DIR, 'key.pem');
  const certPath = path.join(CERTS_DIR, 'cert.pem');
  const ipFile = path.join(CERTS_DIR, '.last-ip');

  fs.mkdirSync(CERTS_DIR, { recursive: true });
  const lastIp = fs.existsSync(ipFile) ? fs.readFileSync(ipFile, 'utf8').trim() : '';

  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath) || (primaryIp && lastIp !== primaryIp)) {
    const opensslCandidates = [
      'C:\\msys64\\mingw64\\bin\\openssl.exe',
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
      'openssl'
    ];
    const opensslBin = opensslCandidates.find((p) => p === 'openssl' || fs.existsSync(p));
    if (opensslBin) {
      const san = `subjectAltName=IP:${primaryIp || '127.0.0.1'},IP:127.0.0.1,DNS:localhost`;
      try {
        execFileSync(opensslBin, [
          'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
          '-keyout', keyPath, '-out', certPath,
          '-days', '3650', '-subj', '/CN=iPhoneWebcamLocal',
          '-addext', san
        ], { stdio: 'ignore' });
        if (primaryIp) fs.writeFileSync(ipFile, primaryIp, 'utf8');
        console.log(`[TLS] Da tao chung chi HTTPS cho IP ${primaryIp}`);
      } catch (err) {
        console.warn('[TLS] Khong the tao lai chung chi:', err.message);
      }
    }
  }

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath)
  };
}

// --- Zero-dependency RFC 6455 WebSocket implementation ---
class SimpleWS {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.onMessage = null;
    this.onClose = null;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup());
    socket.on('error', () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose();
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) return;

      let payload = this.buffer.subarray(offset + maskLen, totalLen);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i % 4];
        }
        payload = unmasked;
      }

      this.buffer = this.buffer.subarray(totalLen);

      if (opcode === 0x8) { // Close
        this.close();
        return;
      } else if (opcode === 0x9) { // Ping -> Pong
        this._sendFrame(0xA, payload);
      } else if (opcode === 0x1) { // Text
        if (this.onMessage) this.onMessage(payload.toString('utf8'));
      }
    }
  }

  _sendFrame(opcode, data) {
    if (this.closed || this.socket.destroyed) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch (_) {
      this._cleanup();
    }
  }

  send(obj) {
    const str = typeof obj === 'string' ? obj : JSON.stringify(obj);
    this._sendFrame(0x1, str);
  }

  close() {
    if (!this.closed) {
      this._sendFrame(0x8, Buffer.alloc(0));
      this.socket.end();
      this._cleanup();
    }
  }
}

function attachWebSocket(server, onClient) {
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const ws = new SimpleWS(socket);
    onClient(ws, req);
  });
}

// --- Signaling state ---
let phoneClient = null;
let phoneState = {
  connected: false,
  streaming: false,
  settings: {
    facingMode: 'user',       // 'user' (cam truoc) | 'environment' (cam sau)
    orientation: 'portrait',  // 'portrait' (doc 9:16) | 'landscape' (ngang 16:9)
    quality: '720p24',        // '480p24' | '720p24' | '720p30'
    mirror: true,
    fitMode: 'contain'        // 'contain' (giu nguyen khung doc) | 'cover' (lap day 16:9)
  },
  actualRes: ''
};

const viewers = new Map();     // viewerId -> { ws, label }
const dashboards = new Set();  // dashboard ws (control-only or preview)
let nextId = 1;

function broadcastStatus() {
  const payload = {
    type: 'status',
    phone: phoneState,
    obsConnected: Array.from(viewers.values()).some((v) => v.label === 'obs'),
    viewerCount: viewers.size
  };
  for (const ws of dashboards) ws.send(payload);
  for (const v of viewers.values()) v.send ? v.send(payload) : v.ws.send(payload);
}

function handleClient(ws) {
  let role = null;
  let viewerId = null;

  ws.onMessage = (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'register') {
      role = msg.role;
      if (role === 'phone') {
        if (phoneClient && phoneClient !== ws) {
          phoneClient.send({ type: 'kicked' });
          phoneClient.close();
        }
        phoneClient = ws;
        phoneState.connected = true;
        if (msg.settings) phoneState.settings = { ...phoneState.settings, ...msg.settings };
        phoneState.streaming = !!msg.streaming;
        console.log('[Phone] iPhone da ket noi.');
        broadcastStatus();

        // Notify phone of existing viewers if already streaming
        if (phoneState.streaming) {
          for (const vid of viewers.keys()) {
            phoneClient.send({ type: 'viewer-join', viewerId: vid });
          }
        }
      } else if (role === 'viewer') {
        viewerId = 'v' + (nextId++);
        viewers.set(viewerId, { ws, label: msg.label || 'viewer' });
        ws.send({ type: 'registered', viewerId, phone: phoneState });
        console.log(`[Viewer] ${msg.label || 'viewer'} (${viewerId}) da ket noi.`);
        broadcastStatus();
        if (phoneClient && phoneState.streaming) {
          phoneClient.send({ type: 'viewer-join', viewerId });
        }
      } else if (role === 'dashboard') {
        dashboards.add(ws);
        ws.send({
          type: 'status',
          phone: phoneState,
          obsConnected: Array.from(viewers.values()).some((v) => v.label === 'obs'),
          viewerCount: viewers.size
        });
      }
      return;
    }

    if (msg.type === 'phone-state' && role === 'phone') {
      const wasStreaming = phoneState.streaming;
      phoneState.streaming = !!msg.streaming;
      if (msg.settings) phoneState.settings = { ...phoneState.settings, ...msg.settings };
      if (typeof msg.actualRes === 'string') phoneState.actualRes = msg.actualRes;
      broadcastStatus();

      if (!wasStreaming && phoneState.streaming) {
        for (const vid of viewers.keys()) {
          phoneClient.send({ type: 'viewer-join', viewerId: vid });
        }
      } else if (wasStreaming && !phoneState.streaming) {
        for (const v of viewers.values()) {
          v.ws.send({ type: 'stream-stopped' });
        }
      }
      return;
    }

    // Relay WebRTC signaling between phone and a specific viewer
    if (msg.type === 'offer' || msg.type === 'ice-from-phone') {
      if (role !== 'phone') return;
      const target = viewers.get(msg.viewerId);
      if (target) target.ws.send(msg);
      return;
    }

    if (msg.type === 'answer' || msg.type === 'ice-from-viewer') {
      if (role !== 'viewer' || !phoneClient) return;
      phoneClient.send({ ...msg, viewerId });
      return;
    }

    // Remote control from PC dashboard -> phone (and mirror/fitMode -> viewers)
    if (msg.type === 'control') {
      if (msg.settings) {
        phoneState.settings = { ...phoneState.settings, ...msg.settings };
        broadcastStatus();
      }
      if (phoneClient) {
        phoneClient.send(msg);
      }
    }
  };

  ws.onClose = () => {
    if (role === 'phone' && phoneClient === ws) {
      phoneClient = null;
      phoneState.connected = false;
      phoneState.streaming = false;
      phoneState.actualRes = '';
      console.log('[Phone] iPhone da ngat ket noi.');
      for (const v of viewers.values()) {
        v.ws.send({ type: 'stream-stopped' });
      }
      broadcastStatus();
    } else if (role === 'viewer' && viewerId) {
      viewers.delete(viewerId);
      if (phoneClient) phoneClient.send({ type: 'viewer-leave', viewerId });
      broadcastStatus();
    } else if (role === 'dashboard') {
      dashboards.delete(ws);
    }
  };
}

// --- Static HTTP handler ---
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function createRequestHandler(lanIps) {
  return (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/api/info') {
      const primaryIp = lanIps[0]?.address || '127.0.0.1';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        primaryIp,
        lanIps,
        phoneUrl: `https://${primaryIp}:${HTTPS_PORT}/phone`,
        obsUrl: `http://127.0.0.1:${HTTP_PORT}/obs`,
        dashboardUrl: `http://127.0.0.1:${HTTP_PORT}/`
      }));
      return;
    }

    let file = 'index.html';
    if (urlPath === '/phone') file = 'phone.html';
    else if (urlPath === '/obs') file = 'obs.html';
    else if (urlPath !== '/' && urlPath !== '/index.html') {
      file = path.basename(urlPath);
    }

    const fullPath = path.join(PUBLIC_DIR, file);
    if (!fs.existsSync(fullPath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(fullPath).pipe(res);
  };
}

// --- Start servers ---
const lanIps = getLanIps();
const primaryIp = lanIps[0]?.address || '127.0.0.1';
const tlsOptions = ensureCerts(primaryIp);
const handler = createRequestHandler(lanIps);

const httpServer = http.createServer(handler);
const httpsServer = https.createServer(tlsOptions, handler);

attachWebSocket(httpServer, handleClient);
attachWebSocket(httpsServer, handleClient);

httpServer.listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`\n==================================================`);
  console.log(`  iPhone Webcam (Local WebRTC -> OBS Studio)`);
  console.log(`==================================================`);
  console.log(`  Bang dieu khien PC : http://127.0.0.1:${HTTP_PORT}/`);
  console.log(`  Link OBS Source    : http://127.0.0.1:${HTTP_PORT}/obs`);
  console.log(`  Link mo tren iPhone: https://${primaryIp}:${HTTPS_PORT}/phone`);
  console.log(`==================================================\n`);
});

httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
  console.log(`[HTTPS] Dang lang nghe tren cong ${HTTPS_PORT} (Wi-Fi / LAN)`);
});
