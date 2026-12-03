import { exigir } from './validacion';

type Asignacion = {
  frecuenciaId: string;
  busId: string;
  conductor: string | null;
  conductorSecundario?: string | null;
  dia: string;
  salida: string;
  liberacion: string;
};

type Intervalo = { ini: number; fin: number };

function haySolape(lista: readonly Intervalo[] | undefined, ini: number, fin: number): boolean {
  if (!lista) return false;
  for (const prev of lista) {
    if (prev.ini < fin && ini < prev.fin) return true;
  }
  return false;
}

function registrarIntervalo(
  mapa: Map<string, Intervalo[]>,
  clave: string,
  ini: number,
  fin: number,
) {
  const existente = mapa.get(clave);
  if (existente) {
    existente.push({ ini, fin });
  } else {
    mapa.set(clave, [{ ini, fin }]);
  }
}

export function detectarConflictosEnLote(asignaciones: readonly Asignacion[]) {
  const frecuenciasPorDia = new Set<string>();
  const intervalosPorBus = new Map<string, Intervalo[]>();
  const intervalosPorConductor = new Map<string, Intervalo[]>();

  for (const actual of asignaciones) {
    const clave = `${actual.frecuenciaId}:${actual.dia}`;
    exigir(!frecuenciasPorDia.has(clave), 'No dupliques la misma frecuencia el mismo día.');
    frecuenciasPorDia.add(clave);

    const secActual = actual.conductorSecundario ?? null;
    if (actual.conductor && secActual) {
      exigir(
        actual.conductor !== secActual,
        'El conductor principal y el segundo conductor deben ser personas distintas.',
      );
    }

    const ini = Date.parse(actual.salida);
    const fin = Date.parse(actual.liberacion);

    exigir(
      !haySolape(intervalosPorBus.get(actual.busId), ini, fin),
      'El bus tiene dos asignaciones superpuestas en el lote.',
    );

    const tripulacionActual = [actual.conductor, secActual].filter(
      (x): x is string => Boolean(x),
    );
    for (const cid of tripulacionActual) {
      exigir(
        !haySolape(intervalosPorConductor.get(cid), ini, fin),
        'El conductor tiene dos asignaciones superpuestas en el lote.',
      );
    }

    registrarIntervalo(intervalosPorBus, actual.busId, ini, fin);
    for (const cid of tripulacionActual) {
      registrarIntervalo(intervalosPorConductor, cid, ini, fin);
    }
  }
}
