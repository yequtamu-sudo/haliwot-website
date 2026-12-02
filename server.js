const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;
const UPLOADS_DIR = path.join(ROOT_DIR, "uploads");
const DB_FILE = path.join(ROOT_DIR, "photos.json");
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB limit for Base64 image payloads

const ALLOWED_SECTIONS = new Set([
  "momdad",
  "brotherhood",
  "relatives",
  "friends",
  "events"
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml"
};

function ensureStorage() {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2), "utf8");
  }
}

function readPhotos() {
  ensureStorage();
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePhotos(items) {
  ensureStorage();
  fs.writeFileSync(DB_FILE, JSON.stringify(items, null, 2), "utf8");
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });

    req.on("error", reject);
  });
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
  if (!match) return null;

  const mime = match[1].toLowerCase();
  const extMap = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif"
  };

  return {
    ext: extMap[mime] || ".jpg",
    buffer: Buffer.from(match[2], "base64")
  };
}

function serveStaticFile(res, filePath) {
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(ROOT_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  fs.readFile(safePath, (err, content) => {
    if (err) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;

  try {
    // GET /api/photos (optional ?section=...)
    if (req.method === "GET" && pathname === "/api/photos") {
      const section = parsedUrl.searchParams.get("section");
      const photos = readPhotos();
      const filtered = section ? photos.filter((p) => p.section === section) : photos;
      return sendJson(res, 200, filtered);
    }

    // POST /api/photos
    if (req.method === "POST" && pathname === "/api/photos") {
      const body = await readJsonBody(req);
      const section = typeof body.section === "string" ? body.section.trim() : "";
      const caption = typeof body.caption === "string" ? body.caption.trim() : "";
      const date = typeof body.date === "string" ? body.date.trim() : "";

      if (!ALLOWED_SECTIONS.has(section)) {
        return sendJson(res, 400, { error: "Invalid section name" });
      }

      const parsedImage = parseDataUrl(body.dataUrl);
      if (!parsedImage || !parsedImage.buffer.length) {
        return sendJson(res, 400, { error: "Valid image dataUrl is required" });
      }

      ensureStorage();
      const id = crypto.randomUUID();
      const filename = `${section}-${id}${parsedImage.ext}`;
      const diskPath = path.join(UPLOADS_DIR, filename);

      fs.writeFileSync(diskPath, parsedImage.buffer);

      const newPhoto = {
        id,
        section,
        caption: caption || "Untitled memory",
        date,
        filename,
        url: `/uploads/${filename}`,
        createdAt: new Date().toISOString()
      };

      const photos = readPhotos();
      photos.unshift(newPhoto);
      writePhotos(photos);

      return sendJson(res, 201, newPhoto);
    }

    // DELETE /api/photos/:id
    if (req.method === "DELETE" && pathname.startsWith("/api/photos/")) {
      const id = decodeURIComponent(pathname.slice("/api/photos/".length)).trim();
      if (!id) {
        return sendJson(res, 400, { error: "Photo ID is required" });
      }

      const photos = readPhotos();
      const target = photos.find((p) => p.id === id);
      if (!target) {
        return sendJson(res, 404, { error: "Photo not found" });
      }

      const remaining = photos.filter((p) => p.id !== id);
      writePhotos(remaining);

      if (target.filename) {
        const safeName = path.basename(target.filename);
        const fileOnDisk = path.join(UPLOADS_DIR, safeName);
        if (fileOnDisk.startsWith(UPLOADS_DIR) && fs.existsSync(fileOnDisk)) {
          fs.unlinkSync(fileOnDisk);
        }
      }

      return sendJson(res, 200, { deleted: true, id });
    }

    // Serve uploaded images
    if (req.method === "GET" && pathname.startsWith("/uploads/")) {
      const safeName = path.basename(pathname);
      return serveStaticFile(res, path.join(UPLOADS_DIR, safeName));
    }

    // Serve frontend pages and assets
    if (req.method === "GET") {
      if (pathname === "/" || pathname === "/haliwot.html") {
        return serveStaticFile(res, path.join(ROOT_DIR, "haliwot.html"));
      }
      if (pathname === "/pap.css") {
        return serveStaticFile(res, path.join(ROOT_DIR, "pap.css"));
      }
      const candidate = path.join(ROOT_DIR, pathname.replace(/^\/+/, ""));
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return serveStaticFile(res, candidate);
      }
    }

    sendJson(res, 404, { error: "Route not found" });
  } catch (err) {
    if (err.message === "PAYLOAD_TOO_LARGE") {
      return sendJson(res, 413, { error: "Uploaded image exceeds 25 MB limit" });
    }
    if (err.message === "INVALID_JSON") {
      return sendJson(res, 400, { error: "Invalid JSON body" });
    }
    console.error("Server error:", err);
    sendJson(res, 500, { error: "Internal server error" });
  }
});

ensureStorage();

server.listen(PORT, () => {
  console.log(`Tamefamily server running at http://localhost:${PORT}/haliwot.html`);
});