import sharp from "sharp";
import { pool } from "../database";
import { nombreSeguro } from "./validacion";
import {
  borrarArchivoTemporal,
  borrarCreados,
  escribirArchivoDefinitivo,
  leerArchivoTemporal,
} from "./archivos";

export interface ProcesamientoComprobanteFila {
  intento_id: string;
  reserva_id: string;
  cooperativa_id: string;
  actor_id: string;
  estado: "PROCESANDO" | "LISTO" | "ERROR";
  nombre_original: string;
  mime_original: string;
  sha256_original: string;
  referencia: string | null;
  ruta_temporal: string | null;
  comprobante_id: string | null;
}

export interface DepsConversionWebp {
  leerProcesamiento: (intentoId: string) => Promise<ProcesamientoComprobanteFila | null>;
  leerTemporal: (clave: string) => Promise<Buffer>;
  borrarTemporal: (clave: string | null | undefined) => Promise<void>;
  escribirDefinitivo: (
    datos: Buffer,
    nombre: string,
  ) => Promise<{ id: string; clave: string; sha256: string }>;
  borrarDefinitivos: (claves: string[]) => Promise<void>;
  completar: (params: {
    intentoId: string;
    archivoId: string;
    rutaPrivada: string;
    bytes: number;
    sha256: string;
  }) => Promise<{ comprobanteId: string; yaExistia: boolean }>;
  registrarError: (intentoId: string, error: string) => Promise<void>;
  convertir?: (datos: Buffer) => Promise<Buffer>;
}

const enCurso = new Set<string>();

export function nombreArchivoWebp(nombreOriginal: string): string {
  const soloNombre = nombreOriginal.split(/[\\/]/).pop() ?? nombreOriginal;
  const limpio = nombreSeguro(soloNombre);
  const sinExt = limpio.replace(/\.(png|jpe?g|webp)$/i, "");
  return `${sinExt || "comprobante"}.webp`;
}

/** Convierte imágenes de comprobante a WebP preservando orientación EXIF y legibilidad de textos/montos. */
export async function convertirImagenComprobanteAWebp(
  datos: Buffer,
  maxBytes?: number,
): Promise<Buffer> {
  if (!Buffer.isBuffer(datos) || !datos.length) {
    throw new Error("El archivo de imagen está vacío.");
  }
  const convertirCon = async (ladoMaximo: number, calidad: number) =>
    sharp(datos, { failOn: "error" })
      .rotate()
      .resize({
        width: ladoMaximo,
        height: ladoMaximo,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: calidad, smartSubsample: false, effort: 4 })
      .toBuffer();

  let webp = await convertirCon(2200, 90);
  if (maxBytes && webp.length > maxBytes) {
    webp = await convertirCon(1600, 80);
  }
  if (maxBytes && webp.length > maxBytes) {
    throw new Error("La imagen convertida supera el tamaño permitido.");
  }
  if (
    webp.length < 12 ||
    webp.subarray(0, 4).toString("ascii") !== "RIFF" ||
    webp.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("La conversión no generó un archivo WebP válido.");
  }
  return webp;
}

const depsPorDefecto: DepsConversionWebp = {
  leerProcesamiento: async (intentoId: string) =>
    (
      await pool.query<ProcesamientoComprobanteFila>(
        "SELECT * FROM transporte.leer_procesamiento_comprobante($1)",
        [intentoId],
      )
    ).rows[0] ?? null,
  leerTemporal: leerArchivoTemporal,
  borrarTemporal: borrarArchivoTemporal,
  escribirDefinitivo: escribirArchivoDefinitivo,
  borrarDefinitivos: borrarCreados,
  completar: async ({ intentoId, archivoId, rutaPrivada, bytes, sha256 }) =>
    (
      await pool.query<{ resultado: { comprobanteId: string; yaExistia: boolean } }>(
        "SELECT transporte.completar_comprobante_webp($1,$2,$3,$4,$5) AS resultado",
        [intentoId, archivoId, rutaPrivada, bytes, sha256],
      )
    ).rows[0].resultado,
  registrarError: async (intentoId: string, error: string) => {
    await pool.query(
      "SELECT transporte.registrar_error_comprobante_webp($1,$2)",
      [intentoId, error],
    );
  },
};

export async function procesarConversionComprobante(
  intentoId: string,
  deps: DepsConversionWebp = depsPorDefecto,
): Promise<boolean> {
  if (enCurso.has(intentoId)) return false;
  enCurso.add(intentoId);
  let claveDefinitiva: string | null = null;
  try {
    const fila = await deps.leerProcesamiento(intentoId);
    if (!fila || fila.estado !== "PROCESANDO" || !fila.ruta_temporal) {
      return false;
    }

    const original = await deps.leerTemporal(fila.ruta_temporal);
    const convertir = deps.convertir ?? convertirImagenComprobanteAWebp;
    const webp = await convertir(original);

    const definitivo = await deps.escribirDefinitivo(
      webp,
      nombreArchivoWebp(fila.nombre_original),
    );
    claveDefinitiva = definitivo.clave;

    const resultado = await deps.completar({
      intentoId,
      archivoId: definitivo.id,
      rutaPrivada: definitivo.clave,
      bytes: webp.length,
      sha256: definitivo.sha256,
    });

    if (resultado.yaExistia) {
      await deps.borrarDefinitivos([definitivo.clave]);
    }
    claveDefinitiva = null;
    await deps.borrarTemporal(fila.ruta_temporal);
    return true;
  } catch (error) {
    if (claveDefinitiva) {
      await deps.borrarDefinitivos([claveDefinitiva]).catch(() => {});
    }
    const mensaje =
      error instanceof Error && /tamaño permitido/i.test(error.message)
        ? "La imagen convertida supera el tamaño máximo permitido por la cooperativa. Sube una imagen más ligera o PDF."
        : "No se pudo convertir la imagen del comprobante a WebP. Puedes reintentar o subir otro archivo.";
    await deps.registrarError(intentoId, mensaje).catch(() => {});
    return false;
  } finally {
    enCurso.delete(intentoId);
  }
}

export function encolarConversionComprobante(intentoId: string) {
  setImmediate(() => {
    void procesarConversionComprobante(intentoId);
  });
}

export function iniciarProcesamientoComprobantes() {
  const reanudar = () => {
    pool
      .query<{ intento_id: string }>(
        "SELECT intento_id FROM transporte.listar_procesamientos_pendientes()",
      )
      .then((res) => {
        for (const row of res.rows) {
          encolarConversionComprobante(row.intento_id);
        }
      })
      .catch(() => {});
  };
  setTimeout(reanudar, 1_500).unref();
}
