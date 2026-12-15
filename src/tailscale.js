// Small helpers that ask the local Tailscale client who is on the tailnet.
const { execFile } = require('child_process');
const http = require('http');
const os = require('os');

function exeCandidates() {
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files\\Tailscale\\tailscale.exe',
      'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
      'tailscale',
    ];
  }
  return ['tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale', '/snap/bin/tailscale'];
}

function run(exe, args) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err); else resolve(stdout);
    });
  });
}

function ipv4(ips) { return (ips || []).find(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) || (ips || [])[0] || ''; }
function trimDot(s) { return String(s || '').replace(/\.$/, ''); }

// 100.64.0.0/10 is Tailscale's address range.
function localTailscaleIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' || a.family === 4) {
        const [x, y] = a.address.split('.').map(Number);
        if (x === 100 && y >= 64 && y <= 127) out.push(a.address);
      }
    }
  }
  return out;
}

async function status() {
  for (const exe of exeCandidates()) {
    try {
      const data = JSON.parse(await run(exe, ['status', '--json']));
      const self = data.Self || {};
      const peers = Object.values(data.Peer || {}).map(p => ({
        name: (p.HostName && p.HostName !== 'device-of-shared-to-user') ? p.HostName : (trimDot(p.DNSName).split('.')[0] || p.HostName),
        dns: trimDot(p.DNSName),
        ip: ipv4(p.TailscaleIPs),
        online: !!p.Online,
        os: p.OS || '',
      })).filter(p => p.ip).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
      return {
        installed: true,
        running: data.BackendState === 'Running',
        state: data.BackendState,
        self: { name: self.HostName || os.hostname(), dns: trimDot(self.DNSName), ip: ipv4(self.TailscaleIPs) },
        peers,
      };
    } catch { /* try next */ }
  }
  const ips = localTailscaleIPs();
  return { installed: ips.length > 0, running: ips.length > 0, state: ips.length ? 'Running' : 'NotFound', self: { name: os.hostname(), dns: '', ip: ips[0] || '' }, peers: [] };
}

// Ask a device whether Table Share is running on it.
function probe(host, port, timeout = 1500) {
  return new Promise(resolve => {
    const req = http.get({ host, port, path: '/hello', timeout }, res => {
      let body = '';
      res.on('data', d => { body += d; if (body.length > 4096) req.destroy(); });
      res.on('end', () => { try { const j = JSON.parse(body); resolve(j.app === 'table-share' ? j : null); } catch { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

module.exports = { status, probe, localTailscaleIPs };
