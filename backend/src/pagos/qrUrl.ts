import { origenPermitido } from "../origen";

/** Valida una URL pública HTTPS sin credenciales embebidas. */
export function esUrlPublicaHttps(valor: string | undefined): string | null {
  const raw = valor?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const ruta = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${ruta}`;
  } catch {
    return null;
  }
}

/** Limpia una base HTTP(S) sin credenciales embebidas. */
export function limpiarBaseUrl(valor: string | undefined): string | null {
  const raw = valor?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return null;
    }
    const ruta = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${ruta}`;
  } catch {
    return null;
  }
}

/**
 * Resuelve la base pública para que el QR del boleto apunte a una URL navegable
 * desde cualquier celular (priorizando URL explícita o túnel HTTPS).
 */
export function resolverBasePublicaBoleto(
  origenPeticion?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicita = limpiarBaseUrl(env.BOLETO_PUBLIC_URL);
  if (explicita) return explicita;

  const frontHttps = esUrlPublicaHttps(env.FRONTEND_URL);
  if (frontHttps) return frontHttps;

  const extras = [env.EXTRA_ORIGINS, env.FRONTEND_ORIGINS]
    .filter(Boolean)
    .flatMap((v) => v!.split(","));
  for (const candidato of extras) {
    const valida = esUrlPublicaHttps(candidato);
    if (valida) return valida;
  }

  const origenHttps = esUrlPublicaHttps(origenPeticion);
  if (origenHttps && origenPermitido(origenHttps)) return origenHttps;

  return limpiarBaseUrl(env.FRONTEND_URL) ?? "http://127.0.0.1:5173";
}

/** Construye el enlace público del boleto que conserva el UUID para el escáner de abordaje. */
export function urlPublicaBoleto(
  qrId: string,
  origenPeticion?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `${resolverBasePublicaBoleto(origenPeticion, env)}/boleto/${encodeURIComponent(qrId)}`;
}
