import { ErrorOperacion } from './validacion';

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
      tipo: 'MAX_TRABAJO' | 'DESCANSO_OBLIGATORIO';
      diasSeguidos: number;
      diasLibres?: number;
    };

export type FrecuenciaParaPlan = {
  id: string;
  codigo: string;
  hora: string;
  duracion: number;
  grupos: string[];
};

export type BusParaPlan = {
  id: string;
  unidad: string;
  grupo_id: string;
  plano_id: string;
};

export type ConflictoViajeParaPlan = {
  bus_id: string;
  frecuencia_id: string;
  salida: string;
  liberacion_bus: string;
  fecha: string;
};

export type IndisponibilidadParaPlan = {
  bus_id: string;
  desde: string;
  hasta: string;
};

export type PropuestaPlanificada = {
  fecha: string;
  frecuenciaId: string;
  busId: string;
  salida: string;
  llegada: string;
  liberacion: string;
  planoId: string;
};

const MS_DIA = 86_400_000;

/** Diferencia entera en días calendario (`b - a`) para fechas `YYYY-MM-DD`. */
export function diferenciaDias(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / MS_DIA);
}

export function sumarDiasIso(diaIso: string, delta: number): string {
  return new Date(Date.parse(`${diaIso}T12:00:00Z`) + delta * MS_DIA).toISOString().slice(0, 10);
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
    raw && 'maxDiasTrabajo' in raw
      ? raw.maxDiasTrabajo
      : raw && 'max_dias_trabajo_continuo' in raw
        ? raw.max_dias_trabajo_continuo
        : undefined;
  const descRaw =
    raw && 'diasDescanso' in raw
      ? raw.diasDescanso
      : raw && 'dias_descanso_obligatorio' in raw
        ? raw.dias_descanso_obligatorio
        : undefined;
  const paradaRaw =
    raw && 'diasParada' in raw
      ? raw.diasParada
      : raw && 'dias_parada_programada' in raw
        ? raw.dias_parada_programada
        : undefined;

  const maxDiasTrabajo =
    typeof maxRaw === 'number' && Number.isInteger(maxRaw) && maxRaw >= 1 && maxRaw <= 30
      ? maxRaw
      : REGLAS_JORNADA_DEFECTO.maxDiasTrabajo;
  const diasDescanso =
    typeof descRaw === 'number' && Number.isInteger(descRaw) && descRaw >= 0 && descRaw <= 14
      ? descRaw
      : REGLAS_JORNADA_DEFECTO.diasDescanso;
  const diasParada =
    typeof paradaRaw === 'number' && Number.isInteger(paradaRaw) && paradaRaw >= 0 && paradaRaw <= 14
      ? paradaRaw
      : REGLAS_JORNADA_DEFECTO.diasParada;

  return { maxDiasTrabajo, diasDescanso, diasParada };
}

/** Evalúa un conjunto de fechas trabajadas por un bus bajo la regla de días continuos y descanso obligatorio. */
export function evaluarFechasBus(fechas: Iterable<string>, reglas: Pick<ReglasJornada, 'maxDiasTrabajo' | 'diasDescanso'>): ResultadoEvaluacionJornada {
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
          tipo: 'MAX_TRABAJO',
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
        tipo: 'DESCANSO_OBLIGATORIO',
        diasSeguidos: racha,
        diasLibres,
      };
    }
    racha = 1;
  }

  return { ok: true };
}

/** Calcula los días consecutivos trabajados inmediatamente antes de `fechaCandidata`. */
function rachaInmediataPrevia(fechasExistentes: ReadonlySet<string>, fechaCandidata: string): number {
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

/** Calcula el cupo diario máximo de buses en operación respetando las paradas programadas. */
export function cupoDiarioOperativo(totalBusesActivos: number, diasParada: number): number {
  if (totalBusesActivos <= 0) return 0;
  if (diasParada <= 0 || totalBusesActivos <= diasParada) return totalBusesActivos;
  return totalBusesActivos - diasParada;
}

/** Verifica si un bus puede asignarse en `fechaCandidata` respetando trabajo continuo y descanso obligatorio. */
export function busPuedeTrabajarDia(
  fechasExistentes: ReadonlySet<string>,
  fechaCandidata: string,
  reglas: Pick<ReglasJornada, 'maxDiasTrabajo' | 'diasDescanso'>,
  etiquetaBus = 'El bus',
): { ok: boolean; rachaPrevia: number; motivo?: string } {
  const rachaPrevia = rachaInmediataPrevia(fechasExistentes, fechaCandidata);
  if (fechasExistentes.has(fechaCandidata)) {
    return { ok: true, rachaPrevia };
  }

  const evalRes = evaluarFechasBus([...fechasExistentes, fechaCandidata], reglas);
  if (evalRes.ok) {
    return { ok: true, rachaPrevia };
  }

  const motivo =
    evalRes.tipo === 'MAX_TRABAJO'
      ? `${etiquetaBus} supera el máximo de ${reglas.maxDiasTrabajo} día(s) seguidos de trabajo (${evalRes.fechaConflicto}). Debe cumplir ${reglas.diasDescanso} día(s) de descanso obligatorio.`
      : `${etiquetaBus} cumplió ${reglas.maxDiasTrabajo} día(s) seguidos de trabajo y debe descansar ${reglas.diasDescanso} día(s) obligatorios antes del ${evalRes.fechaConflicto}.`;

  return { ok: false, rachaPrevia, motivo };
}

/** Valida un lote completo de asignaciones por bus contra su historial cercano y fechas dentro del lote. */
export function validarJornadasBuses(
  fechasExistentesPorBus: Map<string, Set<string>>,
  nuevasPorBus: Map<string, Set<string>>,
  etiquetasBus: Map<string, string>,
  reglas: Pick<ReglasJornada, 'maxDiasTrabajo' | 'diasDescanso'>,
): void {
  for (const [busId, nuevasFechas] of nuevasPorBus) {
    const combinadas = new Set<string>(fechasExistentesPorBus.get(busId) ?? []);
    for (const f of nuevasFechas) combinadas.add(f);
    const resultado = evaluarFechasBus(combinadas, reglas);
    if (!resultado.ok) {
      const etiqueta = etiquetasBus.get(busId) ?? 'El bus seleccionado';
      if (resultado.tipo === 'MAX_TRABAJO') {
        throw new ErrorOperacion(
          422,
          `${etiqueta} supera el máximo de ${reglas.maxDiasTrabajo} días seguidos de trabajo (${resultado.fechaConflicto}). Requiere ${reglas.diasDescanso} día(s) de descanso obligatorio.`,
        );
      }
      throw new ErrorOperacion(
        422,
        `${etiqueta} completó ${reglas.maxDiasTrabajo} días seguidos de trabajo y debe cumplir ${reglas.diasDescanso} día(s) de descanso obligatorio antes de trabajar el ${resultado.fechaConflicto}.`,
      );
    }
  }
}

/** Valida que en cada día afectado queden al menos `diasParada` buses disponibles en parada programada / respaldo. */
export function validarParadasDiarias(
  busesOperandoPorDia: Map<string, Set<string>>,
  totalBusesActivosConPlano: number,
  reglas: Pick<ReglasJornada, 'diasParada'>,
): void {
  if (reglas.diasParada <= 0 || totalBusesActivosConPlano <= reglas.diasParada) return;
  const maxOperativos = totalBusesActivosConPlano - reglas.diasParada;
  for (const [dia, busesDia] of [...busesOperandoPorDia.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (busesDia.size > maxOperativos) {
      throw new ErrorOperacion(
        422,
        `El ${dia} hay ${busesDia.size} buses asignados y deben permanecer al menos ${reglas.diasParada} bus(es) en parada programada / respaldo (flota activa: ${totalBusesActivosConPlano}, máximo en operación: ${maxOperativos}).`,
      );
    }
  }
}

export type UltimoDiaPrevio = {
  fecha: string;
  porFrecuencia: Map<string, string>;
  ultimaFechaPorBus: Map<string, string>;
};

/** Reconstruye la rueda completa de buses a partir del último día previo guardado para continuar de forma escalonada sin excluir buses. */
function construirAnilloInicial(
  busesOrdenados: BusParaPlan[],
  freqsOrdenadas: FrecuenciaParaPlan[],
  ultimoDiaPrevio: UltimoDiaPrevio | null | undefined,
  primerDia: string | undefined,
): BusParaPlan[] {
  const B = busesOrdenados.length;
  if (B === 0) return [];
  if (!ultimoDiaPrevio || !primerDia) {
    return [...busesOrdenados];
  }

  const busPorId = new Map(busesOrdenados.map((b) => [b.id, b]));
  const enRueda: BusParaPlan[] = [];
  const usados = new Set<string>();

  // 1. Mantener el orden exacto de las frecuencias del último día previo.
  for (const f of freqsOrdenadas) {
    const bid = ultimoDiaPrevio.porFrecuencia.get(f.id);
    const bus = bid ? busPorId.get(bid) : undefined;
    if (bus && !usados.has(bus.id)) {
      enRueda.push(bus);
      usados.add(bus.id);
    }
  }

  // 2. Ubicar después los buses que estaban en Parada ese día (del que trabajó más reciente al que descansó más tiempo).
  const enParada = busesOrdenados
    .filter((b) => !usados.has(b.id))
    .sort((a, b) => {
      const fa = ultimoDiaPrevio.ultimaFechaPorBus.get(a.id) ?? '';
      const fb = ultimoDiaPrevio.ultimaFechaPorBus.get(b.id) ?? '';
      return fb.localeCompare(fa) || a.unidad.localeCompare(b.unidad, 'es', { numeric: true });
    });

  let anillo = [...enRueda, ...enParada];
  const pasos = (((Math.max(1, diferenciaDias(ultimoDiaPrevio.fecha, primerDia)) % B) + B) % B);
  if (pasos > 0) {
    anillo = [...anillo.slice(B - pasos), ...anillo.slice(0, B - pasos)];
  }
  return anillo;
}

/** Genera la planificación automática con desplazamiento diagonal/escalonado en rueda completa día a día, continuando desde el último día previo. */
export function planificarRotacionEscalonada(params: {
  dias: string[];
  frecuencias: FrecuenciaParaPlan[];
  buses: BusParaPlan[];
  reglas: ReglasJornada;
  fechasExistentesPorBus: Map<string, Set<string>>;
  conflictos: ConflictoViajeParaPlan[];
  indisponibilidades: IndisponibilidadParaPlan[];
  descansosPorGrupo: Map<string, Set<number>>;
  permitirMezclaGrupos: boolean;
  grupoId: string | null;
  ultimoDiaPrevio?: UltimoDiaPrevio | null;
  ahoraMs?: number;
}): {
  propuestas: PropuestaPlanificada[];
  avisos: string[];
  paradasPorDia: Record<string, string[]>;
} {
  const {
    dias,
    frecuencias,
    buses,
    reglas,
    conflictos,
    indisponibilidades,
    descansosPorGrupo,
    permitirMezclaGrupos,
    grupoId,
    ultimoDiaPrevio = null,
    ahoraMs = Date.now(),
  } = params;

  const fechasPorBus = new Map<string, Set<string>>();
  for (const [bid, fset] of params.fechasExistentesPorBus) {
    fechasPorBus.set(bid, new Set(fset));
  }

  const busesOrdenados = [...buses].sort((x, y) => x.unidad.localeCompare(y.unidad, 'es', { numeric: true }));
  const freqsOrdenadas = [...frecuencias].sort((x, y) => x.hora.localeCompare(y.hora) || x.codigo.localeCompare(y.codigo));
  const B = busesOrdenados.length;
  const F = freqsOrdenadas.length;
  const cupoDiario = cupoDiarioOperativo(B, reglas.diasParada);

  const propuestas: PropuestaPlanificada[] = [];
  const avisos: string[] = [];
  const paradasPorDia: Record<string, string[]> = {};

  let anillo = construirAnilloInicial(busesOrdenados, freqsOrdenadas, ultimoDiaPrevio, dias[0]);

  for (let d = 0; d < dias.length; d += 1) {
    const fechaDia = dias[d];
    const diaIso = new Date(`${fechaDia}T12:00:00Z`).getUTCDay() || 7;
    if (d > 0 && B > 1) {
      // Desplazar exactamente una posición hacia abajo cada día (última parada sube a la primera frecuencia).
      anillo = [anillo[B - 1], ...anillo.slice(0, B - 1)];
    }

    const busesUsadosHoy = new Set<string>(
      conflictos.filter((v) => v.fecha === fechaDia).map((v) => v.bus_id),
    );

    for (let s = 0; s < F; s += 1) {
      const f = freqsOrdenadas[s];
      const existenteHoy = conflictos.find((v) => v.frecuencia_id === f.id && v.fecha === fechaDia);
      if (existenteHoy) {
        continue;
      }

      if (f.duracion <= 0) {
        avisos.push(`${f.codigo} · ${fechaDia}: revisa los tiempos de la ruta antes de planificar.`);
        continue;
      }

      const salidaMs = Date.parse(`${fechaDia}T${f.hora}:00-05:00`);
      if (salidaMs <= ahoraMs) {
        // Horario ya vencido/pasado: no se asigna ni ensucia con alertas de error.
        continue;
      }

      const llegadaMs = salidaMs + f.duracion * 60_000;
      const liberacionMs = llegadaMs + 30 * 60_000;
      const salida = new Date(salidaMs).toISOString();
      const llegada = new Date(llegadaMs).toISOString();
      const liberacion = new Date(liberacionMs).toISOString();

      const solapa = (inicio: string, fin: string) =>
        Date.parse(inicio) < liberacionMs && salidaMs < Date.parse(fin);

      const compatGrupo = (b: BusParaPlan) => f.grupos.includes(b.grupo_id) || (permitirMezclaGrupos && !grupoId);

      // Respetar el límite diario dejando `diasParada` buses libres en parada / respaldo.
      if (busesUsadosHoy.size >= cupoDiario) {
        avisos.push(
          `${f.codigo} · ${fechaDia}: sin cupo porque se reservan ${reglas.diasParada} bus(es) en parada programada / respaldo.`,
        );
        continue;
      }

      // Prioridad estricta de rueda: 1) dueño escalonado `anillo[s]`, 2) buses saliendo de parada desde abajo, 3) resto del anillo.
      const ordenPrioridad: BusParaPlan[] = [];
      if (B > 0) {
        const idxTitular = s % B;
        ordenPrioridad.push(anillo[idxTitular]);
        for (let i = B - 1; i >= F; i -= 1) {
          if (i !== idxTitular) ordenPrioridad.push(anillo[i]);
        }
        for (let i = 0; i < Math.min(B, F); i += 1) {
          if (i !== idxTitular) ordenPrioridad.push(anillo[i]);
        }
      }

      const candidatos = ordenPrioridad.filter((b) => {
        if (!compatGrupo(b)) return false;
        if (busesUsadosHoy.has(b.id)) return false;
        if (descansosPorGrupo.get(b.grupo_id)?.has(diaIso)) return false;
        if (indisponibilidades.some((i) => i.bus_id === b.id && solapa(i.desde, i.hasta))) return false;
        if (conflictos.some((v) => v.bus_id === b.id && solapa(v.salida, v.liberacion_bus))) return false;
        if (propuestas.some((p) => p.busId === b.id && solapa(p.salida, p.liberacion))) return false;
        return true;
      });

      const elegibles = candidatos.filter((b) => {
        const fechasBus = fechasPorBus.get(b.id) ?? new Set<string>();
        return busPuedeTrabajarDia(fechasBus, fechaDia, reglas, `Bus ${b.unidad}`).ok;
      });

      const ganador = elegibles[0];
      if (ganador) {
        propuestas.push({
          fecha: fechaDia,
          frecuenciaId: f.id,
          busId: ganador.id,
          salida,
          llegada,
          liberacion,
          planoId: ganador.plano_id,
        });
        busesUsadosHoy.add(ganador.id);
        if (!fechasPorBus.has(ganador.id)) fechasPorBus.set(ganador.id, new Set());
        fechasPorBus.get(ganador.id)!.add(fechaDia);
      } else if (candidatos.length > 0) {
        avisos.push(
          `${f.codigo} · ${fechaDia}: los buses disponibles alcanzaron el máximo de ${reglas.maxDiasTrabajo} día(s) seguidos o cumplen sus ${reglas.diasDescanso} día(s) de descanso obligatorio.`,
        );
      } else {
        avisos.push(`${f.codigo} · ${fechaDia}: no hay un bus compatible y disponible.`);
      }
    }

    // Conservar el orden exacto del anillo para Parada 1, Parada 2, Parada 3... (también rotan en diagonal).
    paradasPorDia[fechaDia] = anillo.filter((b) => !busesUsadosHoy.has(b.id)).map((b) => b.id);
  }

  return { propuestas, avisos, paradasPorDia };
}
