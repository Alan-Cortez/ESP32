const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleApiRequest, getLocalIPv4Addresses } = require('./lib/handler');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(res, urlPath) {
  const safePath = path.normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Acceso denegado');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Archivo no encontrado');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (parsedUrl.pathname.startsWith('/api/')) {
    await handleApiRequest(req, res);
    return;
  }
  if (req.method === 'GET') {
    serveStatic(res, parsedUrl.pathname);
    return;
  }
  res.writeHead(404);
  res.end('No encontrado');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🧴 Servidor del Dispensador de Gel activo en:`);
  console.log(`   Local:   http://localhost:${PORT}`);
  for (const ip of getLocalIPv4Addresses()) {
    console.log(`   Red LAN: http://${ip}:${PORT}`);
  }
  console.log(`   Base de datos: ${process.env.TURSO_DATABASE_URL ? 'Turso (nube)' : 'SQLite local (data/dispenser.db)'}\n`);
});
