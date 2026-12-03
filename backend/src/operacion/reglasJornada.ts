import { ErrorOperacion } from './validacion';
import {
  REGLAS_JORNADA_DEFECTO,
  busPuedeTrabajarDia,
  cupoDiarioOperativo,
  diferenciaDias,
  evaluarFechasBus,
  normalizarReglasJornada,
  sumarDiasIso,
  type ReglasJornada,
  type ResultadoEvaluacionJornada,
} from '../../../shared/reglasJornada';

export {
  REGLAS_JORNADA_DEFECTO,
  busPuedeTrabajarDia,
  cupoDiarioOperativo,
  diferenciaDias,
  evaluarFechasBus,
  normalizarReglasJornada,
  sumarDiasIso,
  type ReglasJornada,
  type ResultadoEvaluacionJornada,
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
