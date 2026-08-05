import { readFile } from "node:fs/promises";
import { join, normalize, resolve } from "node:path";
import type { FastifyInstance } from "fastify";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function contentType(path: string): string {
  const dot = path.lastIndexOf(".");
  return (dot >= 0 && CONTENT_TYPES[path.slice(dot)]) || "application/octet-stream";
}

/**
 * Serve a static client (the employee PWA) at /app — dependency-free, same-origin (so
 * the browser calls /chat without CORS). Local-dev convenience, opt-in via clientDir.
 * Path-traversal is prevented by resolving within `dir` and rejecting escapes.
 */
export function registerStaticClient(app: FastifyInstance, dir: string, mount: string): void {
  const root = resolve(dir);

  async function serve(reply: import("fastify").FastifyReply, relPath: string) {
    const abs = resolve(root, "." + normalize("/" + relPath));
    if (abs !== root && !abs.startsWith(root + (process.platform === "win32" ? "\\" : "/"))) {
      return reply.code(403).send({ error: "forbidden" });
    }
    try {
      const body = await readFile(abs);
      return reply.header("content-type", contentType(abs)).send(body);
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
  }

  app.get(mount, (_req, reply) => serve(reply, "index.html"));
  app.get<{ Params: { "*": string } }>(`${mount}/*`, (req, reply) =>
    serve(reply, req.params["*"] || "index.html"),
  );
}
