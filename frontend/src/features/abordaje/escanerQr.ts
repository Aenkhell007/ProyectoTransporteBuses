export interface ErrorCamaraDetalle {
  motivo: string;
  pasos: string[];
}

export type ResultadoSoporteCamara =
  | { ok: true }
  | ({ ok: false } & ErrorCamaraDetalle);

interface DetectorNativo {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorCtor {
  new (opts?: { formats?: string[] }): DetectorNativo;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface DecodificadorQr {
  motor: "nativo" | "compatible";
  detectarEnVideo(video: HTMLVideoElement): Promise<string | null>;
}

/** Verifica si el navegador está en un contexto seguro (HTTPS) y expone MediaDevices. */
export function verificarSoporteCamara(ctx?: {
  isSecureContext?: boolean;
  mediaDevices?: Pick<MediaDevices, "getUserMedia"> | undefined;
}): ResultadoSoporteCamara {
  const win = typeof window !== "undefined" ? window : undefined;
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const seguro = ctx?.isSecureContext ?? Boolean(win?.isSecureContext);
  if (!seguro) {
    return {
      ok: false,
      motivo: "La cámara solo funciona en una conexión segura (HTTPS).",
      pasos: [
        "Abre el panel usando el enlace HTTPS oficial o tu túnel seguro de Cloudflare.",
        "Evita acceder por direcciones HTTP sin cifrado desde el teléfono.",
      ],
    };
  }
  const media = ctx && "mediaDevices" in ctx ? ctx.mediaDevices : nav?.mediaDevices;
  if (!media || typeof media.getUserMedia !== "function") {
    return {
      ok: false,
      motivo: "Este navegador no permite acceso directo a la cámara en vivo.",
      pasos: [
        "En iPhone/iPad usa Safari o Chrome actualizado; en Android usa Chrome o Edge.",
        "Si abriste el enlace dentro de WhatsApp, Telegram o una app interna, pulsa el menú y elige «Abrir en Safari» o «Abrir en Chrome».",
        "También puedes usar «Escanear desde foto» o pegar el código UUID manualmente.",
      ],
    };
  }
  return { ok: true };
}

/** Traduce errores estándar de getUserMedia / WebRTC a instrucciones claras para Android e iOS. */
export function traducirErrorCamara(error: unknown): ErrorCamaraDetalle {
  const err = error as { name?: string; message?: string } | null;
  const nombre = String(err?.name ?? "");

  switch (nombre) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return {
        motivo: "El navegador bloqueó o denegó el permiso para usar la cámara.",
        pasos: [
          "En iPhone/iPad (Safari): toca el ícono «AA» o el candado en la barra de direcciones → Configuración del sitio web → Cámara → Permitir.",
          "En Android (Chrome): toca el ícono junto a la URL → Permisos → Cámara → Permitir y recarga la página.",
          "Verifica también en Ajustes del teléfono que el navegador tenga habilitado el permiso de Cámara.",
        ],
      };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return {
        motivo: "No se detectó ninguna cámara disponible en este dispositivo.",
        pasos: [
          "Comprueba que el dispositivo tenga cámara operativa o conecta una cámara externa.",
          "Si estás usando una tablet o teléfono con cámara restringida, usa «Escanear desde foto» o el ingreso manual del UUID.",
        ],
      };
    case "NotReadableError":
    case "TrackStartError":
      return {
        motivo: "Otra aplicación está usando la cámara o el sistema impidió iniciarla.",
        pasos: [
          "Cierra otras pestañas o aplicaciones (cámara, videollamadas, otros escáneres) e inténtalo de nuevo.",
          "Si el problema persiste, recarga la pestaña del navegador.",
        ],
      };
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return {
        motivo: "La configuración solicitada no es compatible con la cámara del dispositivo.",
        pasos: [
          "Pulsa «Escanear QR con cámara» nuevamente para usar el perfil automático.",
          "También puedes utilizar «Escanear desde foto».",
        ],
      };
    case "SecurityError":
      return {
        motivo: "El navegador restringió el acceso a la cámara por política de seguridad.",
        pasos: [
          "Asegúrate de navegar por HTTPS en la ventana principal del navegador (no dentro de una app embebida).",
        ],
      };
    case "AbortError":
      return {
        motivo: "La inicialización de la cámara se interrumpió antes de completarse.",
        pasos: ["Intenta abrir el escáner nuevamente sin cambiar de aplicación durante el inicio."],
      };
    default:
      return {
        motivo: "No se pudo iniciar la cámara en este navegador.",
        pasos: [
          "Concede permiso de cámara cuando el navegador lo solicite y asegúrate de usar HTTPS.",
          "Si estás en un navegador interno, ábrelo en Safari (iOS) o Chrome (Android), o usa «Escanear desde foto».",
        ],
      };
  }
}

/** Solicita la cámara trasera por defecto y hace fallback genérico si el hardware rechaza los constraints. */
export async function solicitarStreamCamaraTrasera(
  mediaDevices: Pick<MediaDevices, "getUserMedia">,
): Promise<MediaStream> {
  try {
    return await mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
  } catch (error) {
    const nombre = String((error as { name?: string } | null)?.name ?? "");
    if (["OverconstrainedError", "ConstraintNotSatisfiedError", "NotFoundError"].includes(nombre)) {
      return await mediaDevices.getUserMedia({ video: true, audio: false });
    }
    throw error;
  }
}

/** Detiene todos los tracks de video activos y limpia el elemento <video> para liberar el hardware móvil. */
export function detenerStream(
  stream: MediaStream | null,
  video?: Pick<HTMLVideoElement, "srcObject"> | null,
): void {
  if (stream) {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignorar errores al cerrar tracks ya detenidos.
      }
    }
  }
  if (video && video.srcObject) {
    video.srcObject = null;
  }
}

function dibujarEnCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  fuente: CanvasImageSource,
  anchoOriginal: number,
  altoOriginal: number,
): ImageData | null {
  if (anchoOriginal <= 0 || altoOriginal <= 0) return null;
  const maxLado = 720;
  const escala = Math.min(1, maxLado / Math.max(anchoOriginal, altoOriginal));
  const w = Math.max(1, Math.round(anchoOriginal * escala));
  const h = Math.max(1, Math.round(altoOriginal * escala));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.drawImage(fuente, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/** Crea el decodificador QR usando BarcodeDetector nativo si soporta qr_code, o jsQR en Safari iOS / Firefox / WebViews. */
export async function crearDecodificadorQr(): Promise<DecodificadorQr> {
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  let nativo: DetectorNativo | null = null;
  const Ctor = (window as Window & { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (typeof Ctor === "function") {
    try {
      const formatos = typeof Ctor.getSupportedFormats === "function" ? await Ctor.getSupportedFormats() : ["qr_code"];
      if (formatos.includes("qr_code")) {
        nativo = new Ctor({ formats: ["qr_code"] });
      }
    } catch {
      nativo = null;
    }
  }

  return {
    motor: nativo ? "nativo" : "compatible",
    async detectarEnVideo(video: HTMLVideoElement): Promise<string | null> {
      if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;
      if (nativo) {
        try {
          const res = await nativo.detect(video);
          const val = res[0]?.rawValue?.trim();
          if (val) return val;
        } catch {
          nativo = null;
        }
      }
      if (!ctx) return null;
      const imageData = dibujarEnCanvas(canvas, ctx, video, video.videoWidth, video.videoHeight);
      if (!imageData) return null;
      const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "attemptBoth" });
      return code?.data?.trim() || null;
    },
  };
}

/** Decodifica un código QR desde una fotografía tomada con la cámara del móvil (respaldo universal). */
export async function decodificarQrDesdeArchivo(archivo: File): Promise<string | null> {
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(archivo);
    try {
      const imageData = dibujarEnCanvas(canvas, ctx, bitmap, bitmap.width, bitmap.height);
      if (!imageData) return null;
      const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "attemptBoth" });
      return code?.data?.trim() || null;
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const imageData = dibujarEnCanvas(canvas, ctx, img, img.naturalWidth, img.naturalHeight);
    if (!imageData) return null;
    const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "attemptBoth" });
    return code?.data?.trim() || null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
