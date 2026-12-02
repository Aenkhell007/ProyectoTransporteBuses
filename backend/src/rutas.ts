import { Router, type Request, type Response } from "express";
import sharp from "sharp";
import { pool } from "./database";

/** Imágenes públicas verificadas (logo de cooperativa y fotos de flota) con caché HTTP, ETag y WebP. */
export const publicoRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 80;

type EntradaImagenCache = {
  mime: string;
  contenido: Buffer;
  etag: string;
  expira: number;
};

const cacheImagenes = new Map<string, EntradaImagenCache>();

function leerCacheImagen(clave: string): EntradaImagenCache | null {
  const entrada = cacheImagenes.get(clave);
  if (!entrada) return null;
  if (entrada.expira <= Date.now()) {
    cacheImagenes.delete(clave);
    return null;
  }
  cacheImagenes.delete(clave);
  cacheImagenes.set(clave, entrada);
  return entrada;
}

function guardarCacheImagen(clave: string, valor: EntradaImagenCache) {
  if (cacheImagenes.size >= CACHE_MAX) {
    const primera = cacheImagenes.keys().next().value;
    if (primera !== undefined) cacheImagenes.delete(primera);
  }
  cacheImagenes.set(clave, valor);
}

async function enviarImagen(
  req: Request,
  res: Response,
  sql: string,
  opciones: { tipo: "logo" | "bus"; anchoMax: number },
) {
  const id = String(req.params.id ?? "");
  if (!UUID.test(id)) {
    res.status(404).json({ error: "Imagen no disponible." });
    return;
  }

  const accept = String(req.headers.accept ?? "").toLowerCase();
  const prefiereWebp = accept.includes("image/webp");
  const formato = prefiereWebp
    ? "webp"
    : opciones.tipo === "bus"
      ? "jpeg"
      : "png";
  const clave = `${opciones.tipo}:${id}:${formato}`;

  const enCache = leerCacheImagen(clave);
  if (enCache) {
    res.setHeader("ETag", enCache.etag);
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    res.setHeader("Vary", "Accept");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    if (req.headers["if-none-match"] === enCache.etag) {
      res.status(304).end();
      return;
    }
    res.type(enCache.mime).send(enCache.contenido);
    return;
  }

  try {
    const fila = (await pool.query(sql, [id])).rows[0] as
      | { mime: string; contenido: Buffer; sha256: string }
      | undefined;
    if (!fila?.contenido || !MIMES.has(fila.mime)) {
      res.status(404).json({ error: "Imagen no disponible." });
      return;
    }

    let salidaMime = fila.mime;
    let salidaBuffer = fila.contenido;
    try {
      const pipeline = sharp(fila.contenido, { limitInputPixels: 8192 * 8192 })
        .rotate()
        .resize({ width: opciones.anchoMax, withoutEnlargement: true });
      if (formato === "webp") {
        salidaBuffer = await pipeline
          .webp({ quality: opciones.tipo === "bus" ? 78 : 84 })
          .toBuffer();
        salidaMime = "image/webp";
      } else if (formato === "jpeg") {
        salidaBuffer = await pipeline
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer();
        salidaMime = "image/jpeg";
      } else {
        salidaBuffer = await pipeline
          .png({ compressionLevel: 9, palette: true })
          .toBuffer();
        salidaMime = "image/png";
      }
    } catch {
      // Si la imagen ya venía válida pero sharp falla al transcodificar, conserva el original.
      salidaBuffer = fila.contenido;
      salidaMime = fila.mime;
    }

    const etag = `"${fila.sha256}-${formato}"`;
    guardarCacheImagen(clave, {
      mime: salidaMime,
      contenido: salidaBuffer,
      etag,
      expira: Date.now() + CACHE_TTL_MS,
    });

    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    res.setHeader("Vary", "Accept");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }
    res.type(salidaMime).send(salidaBuffer);
  } catch {
    res.status(503).json({ error: "No se pudo cargar la imagen." });
  }
}

publicoRouter.get("/cooperativas/:id/logo", (req, res) =>
  enviarImagen(
    req,
    res,
    "SELECT mime,contenido,sha256 FROM transporte.logo_publico_cooperativa($1::uuid)",
    { tipo: "logo", anchoMax: 360 },
  ),
);
publicoRouter.get("/imagenes/:id", (req, res) =>
  enviarImagen(
    req,
    res,
    "SELECT mime,contenido,sha256 FROM transporte.imagen_publica_flota($1::uuid)",
    { tipo: "bus", anchoMax: 640 },
  ),
);

publicoRouter.get("/boletos/:qr", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const qr = String(req.params.qr ?? "").trim();
  if (!UUID.test(qr)) {
    res.status(404).json({ error: "Boleto no encontrado o código QR inválido." });
    return;
  }
  try {
    const fila = (
      await pool.query("SELECT transporte.consultar_boleto_publico($1::uuid) AS datos", [qr])
    ).rows[0] as { datos?: unknown } | undefined;
    if (!fila?.datos) {
      res.status(404).json({ error: "Boleto no encontrado o código QR inválido." });
      return;
    }
    res.json(fila.datos);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "P0002") {
      res.status(404).json({ error: "Boleto no encontrado o código QR inválido." });
      return;
    }
    res.status(503).json({ error: "No se pudo consultar el boleto." });
  }
});
