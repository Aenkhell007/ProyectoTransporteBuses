import type { Bus, Frecuencia, IndisponibilidadConductor, Viaje } from './api';

export interface TripulacionCelda {
  conductorId: string | null;
  conductorSecundarioId: string | null;
}

export const claveCelda = (fecha: string, frecuenciaId: string) =>
  `${fecha}::${frecuenciaId}`;

export const claveBusDia = (busId: string, dia: string) => `${busId}::${dia}`;

export const salidaEnMs = (fecha: string, hora: string) =>
  Date.parse(`${fecha}T${hora}:00-05:00`);

export const etiquetaDia = (dia: string) =>
  new Date(dia + 'T12:00Z').toLocaleDateString('es-EC', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export function intervaloCeldaMs(
  frecuencias: readonly Frecuencia[],
  fecha: string,
  freqId: string,
): { ini: number; fin: number } | null {
  const f = frecuencias.find((x) => x.id === freqId);
  if (!f) return null;
  const ini = salidaEnMs(fecha, f.hora);
  const durMin = Number(f.paradas.at(-1)?.minutos ?? 0);
  const fin = ini + (Math.max(1, durMin) + 30) * 60_000;
  return { ini, fin };
}

export interface ContextoEstadoConductor {
  frecuencias: readonly Frecuencia[];
  viajes: readonly Viaje[];
  indisponibilidadesConductor: readonly IndisponibilidadConductor[];
  dias: readonly string[];
  busEnCelda: (fecha: string, freqId: string) => string;
  tripulacionEnCelda: (fecha: string, freqId: string) => TripulacionCelda;
}

const solapaIntervalos = (aIni: number, aFin: number, bIni: number, bFin: number) =>
  aIni < bFin && bIni < aFin;

/** Evalúa si un chofer está disponible, en descanso o ya asignado en otro viaje solapado. */
export function estadoConductorEnCelda(
  ctx: ContextoEstadoConductor,
  conductorId: string,
  fecha: string,
  freqId: string,
  extrasOcupados: ReadonlyArray<{ cid: string; ini: number; fin: number }> = [],
): 'OK' | 'DESCANSO' | 'OCUPADO' {
  const rangoCelda = intervaloCeldaMs(ctx.frecuencias, fecha, freqId);
  if (!rangoCelda) return 'OK';

  for (const ind of ctx.indisponibilidadesConductor) {
    if (
      ind.conductor_id === conductorId &&
      solapaIntervalos(
        Date.parse(ind.desde),
        Date.parse(ind.hasta),
        rangoCelda.ini,
        rangoCelda.fin,
      )
    ) {
      return 'DESCANSO';
    }
  }

  const claveActual = claveCelda(fecha, freqId);
  const revisadas = new Set<string>();
  const revisarPar = (
    k: string,
    c1: string | null,
    c2: string | null,
    ini: number,
    fin: number,
  ) => {
    if (k === claveActual || revisadas.has(k)) return false;
    revisadas.add(k);
    return (
      (c1 === conductorId || c2 === conductorId) &&
      solapaIntervalos(ini, fin, rangoCelda.ini, rangoCelda.fin)
    );
  };

  for (const f of ctx.frecuencias) {
    if (!f.activa) continue;
    for (const dia of ctx.dias) {
      const k = claveCelda(dia, f.id);
      const bid = ctx.busEnCelda(dia, f.id);
      if (!bid) continue;
      const t = ctx.tripulacionEnCelda(dia, f.id);
      const rg = intervaloCeldaMs(ctx.frecuencias, dia, f.id);
      if (rg && revisarPar(k, t.conductorId, t.conductorSecundarioId, rg.ini, rg.fin)) {
        return 'OCUPADO';
      }
    }
  }

  for (const v of ctx.viajes) {
    if (['CANCELADO', 'FINALIZADO'].includes(v.estado)) continue;
    const k = claveCelda(v.fecha, v.frecuencia_id);
    if (
      revisarPar(
        k,
        v.conductor_id,
        v.conductor_secundario_id ?? null,
        Date.parse(v.salida),
        Date.parse(v.liberacion_bus),
      )
    ) {
      return 'OCUPADO';
    }
  }

  for (const ex of extrasOcupados) {
    if (
      ex.cid === conductorId &&
      solapaIntervalos(ex.ini, ex.fin, rangoCelda.ini, rangoCelda.fin)
    ) {
      return 'OCUPADO';
    }
  }
  return 'OK';
}

export function preseleccionarTripulacionDeBus(
  ctx: ContextoEstadoConductor & {
    buses: readonly Bus[];
    conductoresActivos: ReadonlySet<string>;
  },
  busId: string,
  fecha: string,
  freqId: string,
): TripulacionCelda {
  if (!busId) return { conductorId: null, conductorSecundarioId: null };
  const b = ctx.buses.find((x) => x.id === busId);
  const p = b?.conductor_principal_id ?? null;
  const s = b?.conductor_secundario_id ?? null;
  const conductorId =
    p && ctx.conductoresActivos.has(p) && estadoConductorEnCelda(ctx, p, fecha, freqId) === 'OK'
      ? p
      : null;
  const rg = intervaloCeldaMs(ctx.frecuencias, fecha, freqId);
  const extras = conductorId && rg ? [{ cid: conductorId, ...rg }] : [];
  const conductorSecundarioId =
    s &&
    s !== conductorId &&
    ctx.conductoresActivos.has(s) &&
    estadoConductorEnCelda(ctx, s, fecha, freqId, extras) === 'OK'
      ? s
      : null;
  return { conductorId, conductorSecundarioId };
}
