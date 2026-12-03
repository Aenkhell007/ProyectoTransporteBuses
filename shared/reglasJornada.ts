export type ReglasJornada = {
  maxDiasTrabajo: number;
  diasDescanso: number;
  diasParada: number;
};

export const REGLAS_JORNADA_DEFECTO: ReglasJornada = {
  maxDiasTrabajo: 5,
  diasDescanso: 2,
  diasParada: 2,
};

export type ResultadoEvaluacionJornada =
  | { ok: true }
  | {
      ok: false;
      fechaConflicto: string;
      tipo: "MAX_TRABAJO" | "DESCANSO_OBLIGATORIO";
      diasSeguidos: number;
      diasLibres?: number;
    };

const MS_DIA = 86_400_000;

/** Diferencia entera en días calendario (`b - a`) para fechas `YYYY-MM-DD`. */
export function diferenciaDias(a: string, b: string): number {
  return Math.round(
    (Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / MS_DIA,
  );
}

export function sumarDiasIso(diaIso: string, delta: number): string {
  return new Date(Date.parse(`${diaIso}T12:00:00Z`) + delta * MS_DIA)
    .toISOString()
    .slice(0, 10);
}

/** Normaliza las reglas de jornada desde la base de datos o cuerpo HTTP. */
export function normalizarReglasJornada(
  raw?:
    | Partial<ReglasJornada>
    | {
        max_dias_trabajo_continuo?: number | null;
        dias_descanso_obligatorio?: number | null;
        dias_parada_programada?: number | null;
      }
    | null,
): ReglasJornada {
  const maxRaw =
    raw && "maxDiasTrabajo" in raw
      ? raw.maxDiasTrabajo
      : raw && "max_dias_trabajo_continuo" in raw
        ? raw.max_dias_trabajo_continuo
        : undefined;
  const descRaw =
    raw && "diasDescanso" in raw
      ? raw.diasDescanso
      : raw && "dias_descanso_obligatorio" in raw
        ? raw.dias_descanso_obligatorio
        : undefined;
  const paradaRaw =
    raw && "diasParada" in raw
      ? raw.diasParada
      : raw && "dias_parada_programada" in raw
        ? raw.dias_parada_programada
        : undefined;

  const maxDiasTrabajo =
    typeof maxRaw === "number" &&
    Number.isInteger(maxRaw) &&
    maxRaw >= 1 &&
    maxRaw <= 30
      ? maxRaw
      : REGLAS_JORNADA_DEFECTO.maxDiasTrabajo;
  const diasDescanso =
    typeof descRaw === "number" &&
    Number.isInteger(descRaw) &&
    descRaw >= 0 &&
    descRaw <= 14
      ? descRaw
      : REGLAS_JORNADA_DEFECTO.diasDescanso;
  const diasParada =
    typeof paradaRaw === "number" &&
    Number.isInteger(paradaRaw) &&
    paradaRaw >= 0 &&
    paradaRaw <= 14
      ? paradaRaw
      : REGLAS_JORNADA_DEFECTO.diasParada;

  return { maxDiasTrabajo, diasDescanso, diasParada };
}

/** Calcula el cupo diario máximo de buses en operación respetando las paradas programadas. */
export function cupoDiarioOperativo(
  totalBusesActivos: number,
  diasParada: number,
): number {
  if (totalBusesActivos <= 0) return 0;
  if (diasParada <= 0 || totalBusesActivos <= diasParada) {
    return totalBusesActivos;
  }
  return totalBusesActivos - diasParada;
}

/** Evalúa un conjunto de fechas trabajadas por un bus bajo la regla de días continuos y descanso obligatorio. */
export function evaluarFechasBus(
  fechas: Iterable<string>,
  reglas: Pick<ReglasJornada, "maxDiasTrabajo" | "diasDescanso">,
): ResultadoEvaluacionJornada {
  const ordenadas = [...new Set(fechas)].filter(Boolean).sort();
  if (!ordenadas.length) return { ok: true };

  let racha = 1;
  for (let i = 1; i < ordenadas.length; i += 1) {
    const delta = diferenciaDias(ordenadas[i - 1], ordenadas[i]);
    if (delta === 1) {
      racha += 1;
      if (racha > reglas.maxDiasTrabajo) {
        return {
          ok: false,
          fechaConflicto: ordenadas[i],
          tipo: "MAX_TRABAJO",
          diasSeguidos: racha,
        };
      }
      continue;
    }

    const diasLibres = delta - 1;
    if (racha >= reglas.maxDiasTrabajo && diasLibres < reglas.diasDescanso) {
      return {
        ok: false,
        fechaConflicto: ordenadas[i],
        tipo: "DESCANSO_OBLIGATORIO",
        diasSeguidos: racha,
        diasLibres,
      };
    }
    racha = 1;
  }

  return { ok: true };
}

function rachaInmediataPrevia(
  fechasExistentes: ReadonlySet<string>,
  fechaCandidata: string,
): number {
  let racha = 0;
  let actualMs = Date.parse(`${fechaCandidata}T12:00:00Z`) - MS_DIA;
  while (racha <= 31) {
    const dia = new Date(actualMs).toISOString().slice(0, 10);
    if (!fechasExistentes.has(dia)) break;
    racha += 1;
    actualMs -= MS_DIA;
  }
  return racha;
}

/** Verifica si un bus puede asignarse en `fechaCandidata` respetando trabajo continuo y descanso obligatorio. */
export function busPuedeTrabajarDia(
  fechasExistentes: ReadonlySet<string>,
  fechaCandidata: string,
  reglas: Pick<ReglasJornada, "maxDiasTrabajo" | "diasDescanso">,
  etiquetaBus = "El bus",
): {
  ok: boolean;
  rachaPrevia: number;
  tipo?: "MAX_TRABAJO" | "DESCANSO_OBLIGATORIO";
  motivo?: string;
} {
  const rachaPrevia = rachaInmediataPrevia(fechasExistentes, fechaCandidata);
  if (fechasExistentes.has(fechaCandidata)) {
    return { ok: true, rachaPrevia };
  }

  const evalRes = evaluarFechasBus(
    [...fechasExistentes, fechaCandidata],
    reglas,
  );
  if (evalRes.ok) {
    return { ok: true, rachaPrevia };
  }

  const motivo =
    evalRes.tipo === "MAX_TRABAJO"
      ? `${etiquetaBus} supera el máximo de ${reglas.maxDiasTrabajo} día(s) seguidos de trabajo (${evalRes.fechaConflicto}). Debe cumplir ${reglas.diasDescanso} día(s) de descanso obligatorio.`
      : `${etiquetaBus} cumplió ${reglas.maxDiasTrabajo} día(s) seguidos de trabajo y debe descansar ${reglas.diasDescanso} día(s) obligatorios antes del ${evalRes.fechaConflicto}.`;

  return { ok: false, rachaPrevia, tipo: evalRes.tipo, motivo };
}
