import { compartirLectura, descartarLecturasPendientes } from './lecturasPendientes';
import {
  solicitar as solicitarRespuesta,
  solicitarConCache,
  leerCacheJsonMeta,
  invalidarCacheLecturas,
} from './solicitudes';
import {avisarSesionVencida} from '../features/auth/sesionVencida';
// La URL de la API sale de VITE_API_URL. En el frontend nunca van credenciales de
// base de datos: solo la dirección de la API.
const BASE_URL = ((import.meta.env.VITE_API_URL as string | undefined) ?? '/api').replace(
  /\/+$/,
  '',
);
const RUTAS_CACHE_LARGO = [
  '/catalogos/',
  '/mikel/ambitos/',
  '/mikel/identidad/ambitos',
];
const RUTAS_CACHE_CORTO = [
  '/operacion/contexto',
  '/operacion/personal',
  '/operacion/politica',
  '/operacion/reportes',
  '/operacion/politica-reembolso',
  '/mikel/buses',
  '/mikel/grupos',
  '/mikel/compatibilidades',
  '/mikel/configuracion-global',
  '/mikel/identidad',
  '/identidad/administracion',
  '/admin/resumen',
  '/configuracion/pagos',
  '/oficina/contexto',
  '/oficina/resumen',
  '/oficina/reservas',
  '/oficina/comprobantes',
  '/oficina/reembolsos',
  '/mis-viajes',
];
export type OpcionesHttp = RequestInit & { revalidar?: boolean };
function ttlLectura(ruta: string): number {
  if (RUTAS_CACHE_LARGO.some((prefijo) => ruta.startsWith(prefijo))) return 60_000;
  if (RUTAS_CACHE_CORTO.some((prefijo) => ruta.startsWith(prefijo))) return 60_000;
  return 0;
}
export function leerHttpCacheMeta<T>(ruta: string): { datos: T; edadMs: number } | null {
  if (ttlLectura(ruta) <= 0) return null;
  const url = `${BASE_URL}/${ruta.replace(/^\/+/, '')}`;
  return leerCacheJsonMeta<T>(url, { credentials: 'include', headers: new Headers() });
}
export function leerHttpCache<T>(ruta: string): T | null {
  return leerHttpCacheMeta<T>(ruta)?.datos ?? null;
}
/** Precarga silenciosa en memoria de rutas GET compartidas sin interrumpir la interfaz. */
export function precargarHttp(rutas: string[]) {
  for (const ruta of rutas) {
    if (ttlLectura(ruta) > 0 && !leerHttpCache(ruta)) {
      void http(ruta).catch(() => {});
    }
  }
}
export class ApiError extends Error {
  status: number;

  constructor(status: number, mensaje: string) {
    super(mensaje);
    this.name = 'ApiError';
    this.status = status;
  }
}

// Mensajes por código, según la sección "Errores comunes" del contrato.
const MENSAJES: Record<number, string> = {
  400: 'Los datos enviados no son válidos.',
  401: 'Debes iniciar sesión.',
  403: 'No tienes permiso para esta operación.',
  404: 'No se encontró el recurso.',
  409: 'Hay un conflicto con datos existentes (por ejemplo, un valor duplicado).',
  429: 'Demasiadas solicitudes. Espera un momento e inténtalo nuevamente.',
};

async function solicitar<T>(ruta: string, opciones: OpcionesHttp = {}): Promise<T> {
  const { revalidar = false, ...fetchOpciones } = opciones;
  const headers = new Headers(fetchOpciones.headers);
  if (fetchOpciones.body && !(fetchOpciones.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const metodo = (fetchOpciones.method ?? 'GET').toUpperCase();
  const ttl = metodo === 'GET' ? ttlLectura(ruta) : 0;
  const url = `${BASE_URL}/${ruta.replace(/^\/+/, '')}`;
  const init: RequestInit = {
    credentials: 'include',
    ...fetchOpciones,
    headers,
  };
  const respuesta = ttl > 0
    ? await solicitarConCache(url, init, ttl, revalidar)
    : await solicitarRespuesta(url, init);

  if (!respuesta.ok) {
    avisarSesionVencida(respuesta.status);
    const detalle = ['/reservas/','/pagos/','/abordaje/','/mikel/','/oficina/','/admin/','/configuracion/pagos','/identidad/','/operacion/'].some(prefijo=>ruta.startsWith(prefijo)) && [400, 403, 404, 409, 413, 422, 429, 503].includes(respuesta.status)
      ? await respuesta.json().catch(() => null) as { error?: unknown } | null : null;
    throw new ApiError(
      respuesta.status,
      typeof detalle?.error === 'string' && detalle.error.length <= 300
        ? detalle.error : MENSAJES[respuesta.status] ?? 'Ocurrió un error inesperado.',
    );
  }
  if (respuesta.status === 204) return undefined as T;
  return (await respuesta.json()) as T;
}

export function lecturaCompartida<T>(ruta: string): Promise<T> {
  const clave = ruta.replace(/^\/+/, '');
  return compartirLectura(clave, () => solicitar<T>(ruta));
}

export async function http<T>(ruta: string, opciones: OpcionesHttp = {}): Promise<T> {
  const metodo = (opciones.method ?? 'GET').toUpperCase();
  if (metodo === 'GET' || metodo === 'HEAD') return solicitar<T>(ruta, opciones);

  invalidarLecturasHttp();
  try {
    return await solicitar<T>(ruta, opciones);
  } finally {
    invalidarLecturasHttp();
  }
}
export function invalidarLecturasHttp() {
  descartarLecturasPendientes();
  invalidarCacheLecturas();
}

export interface Lista<T> {
  data: T[];
}
