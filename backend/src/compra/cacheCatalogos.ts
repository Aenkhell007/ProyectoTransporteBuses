export interface CacheConInvalidacion<T> {
  obtener: () => Promise<T>;
  invalidar: () => void;
}

/**
 * Caché TTL con deduplicación en vuelo e invalidación por generación.
 * Impide que una consulta iniciada antes de invalidar vuelva a guardar datos obsoletos.
 */
export function crearCacheConInvalidacion<T>(
  ttlMs: number,
  cargar: () => Promise<T>,
  ahora: () => number = () => Date.now(),
): CacheConInvalidacion<T> {
  let generacion = 0;
  let entrada: { datos: T; expira: number } | null = null;
  let pendiente: { generacion: number; promesa: Promise<T> } | null = null;

  return {
    obtener() {
      const ts = ahora();
      if (entrada && entrada.expira > ts) {
        return Promise.resolve(entrada.datos);
      }
      if (pendiente && pendiente.generacion === generacion) {
        return pendiente.promesa;
      }
      const genActual = generacion;
      const promesa = cargar()
        .then((datos) => {
          if (genActual === generacion) {
            entrada = { datos, expira: ahora() + ttlMs };
          }
          return datos;
        })
        .finally(() => {
          if (pendiente?.promesa === promesa) {
            pendiente = null;
          }
        });
      pendiente = { generacion: genActual, promesa };
      return promesa;
    },
    invalidar() {
      generacion += 1;
      entrada = null;
      pendiente = null;
    },
  };
}
