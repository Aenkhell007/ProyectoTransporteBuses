import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { guardarOperacion, hoy, sumarDias, type Asignacion, type Viaje } from './api';
import {
  claveBusDia,
  claveCelda,
  estadoConductorEnCelda as evaluarEstadoConductor,
  etiquetaDia as etiqueta,
  preseleccionarTripulacionDeBus as calcularPreseleccionTripulacion,
  salidaEnMs,
} from './hojaRutaHelpers';
import { busPuedeTrabajarDia, cupoDiarioOperativo, normalizarReglasJornada } from './reglasJornada';
import {
  useOperacion,
  Titulo,
  Caja,
  Campo,
  SelectorAmbito,
  Mensajes,
  Aviso,
  Estado,
  Icono,
  Confirmacion,
  campo,
  boton,
  primario,
} from './ui';

const GRUPO_TODOS = 'TODOS';

export default function HojaRutaGestion() {
  const a = useOperacion(6, 'planificacion');
  const d = a.datos;
  const [grupo, setGrupo] = useState(GRUPO_TODOS);
  const [borradorCeldas, setBorradorCeldas] = useState<Record<string, string>>({});
  const [borradorConductores, setBorradorConductores] = useState<
    Record<string, { conductorId: string | null; conductorSecundarioId: string | null }>
  >({});
  const [celdaTripulacion, setCeldaTripulacion] = useState<{ fecha: string; freqId: string } | null>(null);
  const [paradasDia, setParadasDia] = useState<Record<string, string[]>>({});
  const [avisos, setAvisos] = useState<string[]>([]);
  const [diaMovil, setDiaMovil] = useState(a.desde);
  const [accionEnCurso, setAccionEnCurso] = useState<null | 'generar' | 'guardar' | 'publicar' | 'regla' | 'cancelar'>(null);
  const [cancelacionPendiente, setCancelacionPendiente] = useState<
    null | { modo: 'uno'; viaje: Viaje; etiqueta: string } | { modo: 'lote'; viajes: Viaje[] }
  >(null);
  const [maxDiasInput, setMaxDiasInput] = useState<number>(5);
  const [descansoInput, setDescansoInput] = useState<number>(2);
  const [paradaInput, setParadaInput] = useState<number>(2);
  const [ahoraMs, setAhoraMs] = useState<number>(() => Date.now());
  const fechaActualEcuador = hoy();

  const reglas = useMemo(() => normalizarReglasJornada(d?.cooperativa), [d?.cooperativa]);

  useEffect(() => {
    setMaxDiasInput(reglas.maxDiasTrabajo);
    setDescansoInput(reglas.diasDescanso);
    setParadaInput(reglas.diasParada);
  }, [reglas.maxDiasTrabajo, reglas.diasDescanso, reglas.diasParada, d?.cooperativa.id]);

  // Mantener fechas vigentes desde hoy y refrescar automáticamente al avanzar el reloj o cambiar de día.
  useEffect(() => {
    const actual = hoy();
    if (a.desde < actual) {
      a.setDesde(actual);
      if (a.hasta < actual) {
        a.setHasta(sumarDias(actual, 6));
      }
    } else if (a.hasta < a.desde) {
      a.setHasta(a.desde);
    }
  }, [a.desde, a.hasta, a.setDesde, a.setHasta]);

  useEffect(() => {
    const actualizarVigencia = () => {
      setAhoraMs(Date.now());
      const hoyActual = hoy();
      if (a.desde < hoyActual) {
        a.setDesde(hoyActual);
        if (a.hasta < hoyActual) a.setHasta(sumarDias(hoyActual, 6));
      }
    };
    const timer = window.setInterval(() => {
      actualizarVigencia();
      void a.cargar();
    }, 60_000);
    const alVolver = () => {
      actualizarVigencia();
      void a.cargar();
    };
    window.addEventListener('focus', alVolver);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', alVolver);
    };
  }, [a.desde, a.hasta, a.setDesde, a.setHasta, a.cargar]);

  useEffect(() => {
    setBorradorCeldas({});
    setBorradorConductores({});
    setCeldaTripulacion(null);
    setParadasDia({});
    setAvisos([]);
    setDiaMovil(a.desde);
  }, [d?.cooperativa.id, a.desde, a.hasta]);

  useEffect(() => {
    if (!d) return;
    setGrupo((actual) => {
      if (actual === GRUPO_TODOS) return GRUPO_TODOS;
      if (actual && d.grupos.some((g) => g.id === actual)) return actual;
      return GRUPO_TODOS;
    });
  }, [d]);

  const esTodos = grupo === GRUPO_TODOS;

  const nombreGrupoPorId = useMemo(
    () => new Map((d?.grupos ?? []).map((g) => [g.id, g.nombre])),
    [d?.grupos],
  );

  const dias = useMemo(
    () =>
      Array.from(
        { length: Math.min(31, Math.max(0, (Date.parse(a.hasta) - Date.parse(a.desde)) / 86400000 + 1)) },
        (_, i) => sumarDias(a.desde, i),
      ),
    [a.desde, a.hasta],
  );

  const diasSet = useMemo(() => new Set(dias), [dias]);

  const totalBusesCoopActivos = useMemo(
    () => (d?.buses ?? []).filter((b) => b.activo && b.plano_id).length,
    [d?.buses],
  );

  const busesGrupo = useMemo(
    () =>
      (d?.buses ?? [])
        .filter((b) => b.activo && b.plano_id && (esTodos || !grupo || b.grupo_id === grupo))
        .sort((x, y) => x.unidad.localeCompare(y.unidad, 'es', { numeric: true })),
    [d?.buses, grupo, esTodos],
  );

  const frecuenciasGrupoBase = useMemo(
    () =>
      (d?.frecuencias ?? [])
        .filter((f) => f.activa && (esTodos || !grupo || f.grupos.includes(grupo)))
        .sort((x, y) => x.hora.localeCompare(y.hora) || x.codigo.localeCompare(y.codigo)),
    [d?.frecuencias, grupo, esTodos],
  );

  const actualesPorCelda = useMemo(() => {
    const mapa = new Map<string, Viaje>();
    for (const v of d?.viajes ?? []) {
      if (!['CANCELADO', 'FINALIZADO'].includes(v.estado)) {
        mapa.set(claveCelda(v.fecha, v.frecuencia_id), v);
      }
    }
    return mapa;
  }, [d?.viajes]);

  const esSalidaVencida = (fecha: string, hora: string) => salidaEnMs(fecha, hora) <= ahoraMs;

  // Control estricto de vigencia: excluir frecuencias que ya vencieron en todos los días visibles (salvo viaje EN_RUTA).
  const frecuenciasGrupo = useMemo(
    () =>
      frecuenciasGrupoBase.filter((f) =>
        dias.some((dia) => {
          if (!esSalidaVencida(dia, f.hora)) return true;
          return actualesPorCelda.get(claveCelda(dia, f.id))?.estado === 'EN_RUTA';
        }),
      ),
    [frecuenciasGrupoBase, dias, actualesPorCelda, ahoraMs],
  );

  // Si en un rango multi-día hoy ya vencieron todas las frecuencias activas, ocultar la columna pasada.
  const diasVigentes = useMemo(() => {
    if (dias.length <= 1) return dias;
    const filtrados = dias.filter((dia) =>
      frecuenciasGrupo.some(
        (f) => !esSalidaVencida(dia, f.hora) || actualesPorCelda.get(claveCelda(dia, f.id))?.estado === 'EN_RUTA',
      ),
    );
    return filtrados.length > 0 ? filtrados : dias;
  }, [dias, frecuenciasGrupo, actualesPorCelda, ahoraMs]);

  useEffect(() => {
    if (diasVigentes.length > 0 && !diasVigentes.includes(diaMovil)) {
      setDiaMovil(diasVigentes[0]);
    }
  }, [diasVigentes, diaMovil]);

  const F = frecuenciasGrupo.length;
  const B = busesGrupo.length;
  const cupoDiarioCoop = cupoDiarioOperativo(totalBusesCoopActivos, reglas.diasParada);
  const numParadas = Math.max(reglas.diasParada, Math.max(0, B - F));
  const minimoRecomendado =
    F > 0
      ? Math.max(
          F + reglas.diasParada,
          Math.ceil((F * (reglas.maxDiasTrabajo + reglas.diasDescanso)) / reglas.maxDiasTrabajo),
        )
      : 0;

  function busEnCelda(fecha: string, freqId: string): string {
    const k = claveCelda(fecha, freqId);
    if (k in borradorCeldas) return borradorCeldas[k];
    return actualesPorCelda.get(k)?.bus_id ?? '';
  }

  function tripulacionEnCelda(fecha: string, freqId: string): { conductorId: string | null; conductorSecundarioId: string | null } {
    const k = claveCelda(fecha, freqId);
    if (k in borradorConductores) return borradorConductores[k];
    const v = actualesPorCelda.get(k);
    return {
      conductorId: v?.conductor_id ?? null,
      conductorSecundarioId: v?.conductor_secundario_id ?? null,
    };
  }

  const nombreConductorPorId = useMemo(
    () => new Map((d?.conductores ?? []).map((c) => [c.id, c.nombre])),
    [d?.conductores],
  );

  const contextoConductores = {
    frecuencias: d?.frecuencias ?? [],
    viajes: d?.viajes ?? [],
    indisponibilidadesConductor: d?.indisponibilidadesConductor ?? [],
    dias,
    busEnCelda,
    tripulacionEnCelda,
  };

  function estadoConductorEnCelda(
    conductorId: string,
    fecha: string,
    freqId: string,
    extrasOcupados: ReadonlyArray<{ cid: string; ini: number; fin: number }> = [],
  ) {
    return evaluarEstadoConductor(contextoConductores, conductorId, fecha, freqId, extrasOcupados);
  }

  function preseleccionarTripulacionDeBus(busId: string, fecha: string, freqId: string) {
    return calcularPreseleccionTripulacion(
      {
        ...contextoConductores,
        buses: d?.buses ?? [],
        conductoresActivos: new Set(nombreConductorPorId.keys()),
      },
      busId,
      fecha,
      freqId,
    );
  }

  function esPublicado(fecha: string, freqId: string): boolean {
    const st = actualesPorCelda.get(claveCelda(fecha, freqId))?.estado;
    return st === 'PUBLICADO' || st === 'EN_RUTA';
  }

  function esCeldaBloqueada(fecha: string, freqId: string, hora: string): boolean {
    return esPublicado(fecha, freqId) || esSalidaVencida(fecha, hora);
  }

  // Precomputar fechas trabajadas y estado de jornada O(B * D) en memoria para evitar re-cálculos lentos al renderizar.
  const { fechasPorBusGlobal, operandoCoopPorDia, estadoBusDiaMap } = useMemo(() => {
    const fechasMapa = new Map<string, Set<string>>();
    const operandoMapa = new Map<string, Set<string>>();
    const agregar = (busId: string, dia: string) => {
      if (!busId || !dia) return;
      if (!fechasMapa.has(busId)) fechasMapa.set(busId, new Set());
      fechasMapa.get(busId)!.add(dia);
    };

    for (const h of d?.jornadasHistoricas ?? []) {
      if (!diasSet.has(h.fecha)) agregar(h.bus_id, h.fecha);
    }
    for (const v of d?.viajes ?? []) {
      if (!['CANCELADO'].includes(v.estado) && !diasSet.has(v.fecha)) {
        agregar(v.bus_id, v.fecha);
      }
    }

    const todasFrecuenciasActivas = (d?.frecuencias ?? []).filter((f) => f.activa);
    for (const dia of dias) {
      const usadosDia = new Set<string>();
      operandoMapa.set(dia, usadosDia);
      for (const f of todasFrecuenciasActivas) {
        const k = claveCelda(dia, f.id);
        const busId = k in borradorCeldas ? borradorCeldas[k] : actualesPorCelda.get(k)?.bus_id ?? '';
        if (busId) {
          agregar(busId, dia);
          usadosDia.add(busId);
        }
      }
    }

    const estadoMap = new Map<
      string,
      { ok: boolean; rachaPrevia: number; tipo?: 'MAX_TRABAJO' | 'DESCANSO_OBLIGATORIO'; motivo?: string }
    >();
    for (const b of busesGrupo) {
      const fbus = fechasMapa.get(b.id) ?? new Set<string>();
      for (const dia of diasVigentes) {
        estadoMap.set(
          claveBusDia(b.id, dia),
          busPuedeTrabajarDia(fbus, dia, reglas, `Bus ${b.unidad}`),
        );
      }
    }

    return {
      fechasPorBusGlobal: fechasMapa,
      operandoCoopPorDia: operandoMapa,
      estadoBusDiaMap: estadoMap,
    };
  }, [d?.jornadasHistoricas, d?.viajes, d?.frecuencias, dias, diasVigentes, diasSet, borradorCeldas, actualesPorCelda, busesGrupo, reglas]);

  function fechasSinCelda(busId: string, fechaExcluir: string, freqExcluir: string): Set<string> {
    const base = new Set(fechasPorBusGlobal.get(busId) ?? []);
    if (!base.has(fechaExcluir)) return base;
    // Verificar si el bus tiene otra asignación el mismo día fuera de (fechaExcluir, freqExcluir).
    const otraEseDia = (d?.frecuencias ?? []).some((f) => {
      if (!f.activa || f.id === freqExcluir) return false;
      const k = claveCelda(fechaExcluir, f.id);
      const bid = k in borradorCeldas ? borradorCeldas[k] : actualesPorCelda.get(k)?.bus_id ?? '';
      return bid === busId;
    });
    if (!otraEseDia) base.delete(fechaExcluir);
    return base;
  }

  function paradasDelDia(fecha: string): string[] {
    const usadas = new Set(frecuenciasGrupo.map((f) => busEnCelda(fecha, f.id)).filter(Boolean));
    const ordenPrevio = (paradasDia[fecha] ?? []).filter((id) => !usadas.has(id) && busesGrupo.some((b) => b.id === id));
    const yaEnOrden = new Set(ordenPrevio);
    const restantes = busesGrupo
      .filter((b) => !usadas.has(b.id) && !yaEnOrden.has(b.id))
      .sort((x, y) => {
        const fx = fechasPorBusGlobal.get(x.id);
        const fy = fechasPorBusGlobal.get(y.id);
        let maxX = '';
        if (fx) for (const dTrab of fx) if (dTrab < fecha && dTrab > maxX) maxX = dTrab;
        let maxY = '';
        if (fy) for (const dTrab of fy) if (dTrab < fecha && dTrab > maxY) maxY = dTrab;
        return maxY.localeCompare(maxX) || x.unidad.localeCompare(y.unidad, 'es', { numeric: true });
      })
      .map((b) => b.id);
    return [...ordenPrevio, ...restantes];
  }

  function cambiarBusFrecuencia(fecha: string, freqId: string, nuevoBusId: string) {
    a.setError('');
    const freq = frecuenciasGrupo.find((x) => x.id === freqId);
    if (!freq || esCeldaBloqueada(fecha, freqId, freq.hora)) return;
    if (!nuevoBusId && actualesPorCelda.has(claveCelda(fecha, freqId))) return;
    const actualBusId = busEnCelda(fecha, freqId);
    if (actualBusId === nuevoBusId) return;

    if (nuevoBusId) {
      const bNuevo = busesGrupo.find((b) => b.id === nuevoBusId);
      const check = busPuedeTrabajarDia(
        fechasSinCelda(nuevoBusId, fecha, freqId),
        fecha,
        reglas,
        bNuevo ? `Bus ${bNuevo.unidad}` : 'El bus',
      );
      if (!check.ok) {
        a.setError(check.motivo ?? 'El bus no cumple la regla de jornada y descanso.');
        return;
      }

      // Validar regla de paradas programadas diarias si esta asignación suma un bus nuevo operando ese día.
      const operandoHoy = operandoCoopPorDia.get(fecha) ?? new Set<string>();
      const yaOperabaNuevo = operandoHoy.has(nuevoBusId);
      const liberariaActual = Boolean(
        actualBusId &&
          !(d?.frecuencias ?? []).some((f) => {
            if (!f.activa || f.id === freqId) return false;
            return busEnCelda(fecha, f.id) === actualBusId;
          }),
      );
      const deltaOperando = (yaOperabaNuevo ? 0 : 1) - (liberariaActual ? 1 : 0);
      if (deltaOperando > 0 && operandoHoy.size + deltaOperando > cupoDiarioCoop) {
        a.setError(
          `Deben permanecer al menos ${reglas.diasParada} bus(es) en parada programada / respaldo el ${fecha} (máximo ${cupoDiarioCoop} operando).`,
        );
        return;
      }
    }

    const otraFreq = nuevoBusId
      ? frecuenciasGrupo.find((f) => f.id !== freqId && busEnCelda(fecha, f.id) === nuevoBusId)
      : undefined;

    if (otraFreq && esCeldaBloqueada(fecha, otraFreq.id, otraFreq.hora)) {
      a.setError('Ese bus ya cubre una salida publicada o ya iniciada en esta misma fecha.');
      return;
    }

    const stopsActuales = paradasDelDia(fecha);
    const reemplazo = actualBusId || stopsActuales.find((id) => id !== nuevoBusId) || '';
    if (otraFreq && actualesPorCelda.has(claveCelda(fecha, otraFreq.id)) && !reemplazo) {
      a.setError('No hay otro bus disponible para intercambiar en esta fecha.');
      return;
    }

    if (otraFreq && reemplazo) {
      const bReemp = busesGrupo.find((b) => b.id === reemplazo);
      const checkReemp = busPuedeTrabajarDia(
        fechasSinCelda(reemplazo, fecha, otraFreq.id),
        fecha,
        reglas,
        bReemp ? `Bus ${bReemp.unidad}` : 'El bus de respaldo',
      );
      if (!checkReemp.ok) {
        a.setError(checkReemp.motivo ?? 'El bus de intercambio está en descanso obligatorio.');
        return;
      }
    }

    setBorradorCeldas((prev) => {
      const next = { ...prev, [claveCelda(fecha, freqId)]: nuevoBusId };
      if (otraFreq) {
        next[claveCelda(fecha, otraFreq.id)] = reemplazo;
      }
      return next;
    });
    setBorradorConductores((prev) => {
      const next = {
        ...prev,
        [claveCelda(fecha, freqId)]: preseleccionarTripulacionDeBus(nuevoBusId, fecha, freqId),
      };
      if (otraFreq) {
        next[claveCelda(fecha, otraFreq.id)] = preseleccionarTripulacionDeBus(reemplazo, fecha, otraFreq.id);
      }
      return next;
    });

    setParadasDia((prev) => {
      const base = prev[fecha] ?? stopsActuales;
      if (otraFreq) {
        if (!actualBusId && reemplazo && base.includes(reemplazo)) {
          return { ...prev, [fecha]: base.filter((id) => id !== reemplazo) };
        }
        return prev;
      }
      if (nuevoBusId && base.includes(nuevoBusId)) {
        return {
          ...prev,
          [fecha]: base.map((id) => (id === nuevoBusId ? actualBusId : id)).filter(Boolean),
        };
      }
      return prev;
    });
  }

  function cambiarBusParada(fecha: string, idxParada: number, nuevoBusId: string) {
    a.setError('');
    const stops = paradasDelDia(fecha);
    const busSaliente = stops[idxParada] ?? '';
    if (busSaliente === nuevoBusId) return;

    const freqConNuevoBus = nuevoBusId
      ? frecuenciasGrupo.find((f) => busEnCelda(fecha, f.id) === nuevoBusId)
      : undefined;

    if (freqConNuevoBus) {
      if (esCeldaBloqueada(fecha, freqConNuevoBus.id, freqConNuevoBus.hora)) {
        a.setError('No puedes mover a parada un bus con salida publicada o ya iniciada ese día.');
        return;
      }
      const reemplazo =
        busSaliente || stops.find((id, idx) => idx !== idxParada && id && id !== nuevoBusId) || '';
      if (actualesPorCelda.has(claveCelda(fecha, freqConNuevoBus.id)) && !reemplazo) {
        a.setError('No hay un bus disponible para reemplazar la salida en borrador.');
        return;
      }
      if (reemplazo) {
        const bReemp = busesGrupo.find((b) => b.id === reemplazo);
        const checkReemp = busPuedeTrabajarDia(
          fechasSinCelda(reemplazo, fecha, freqConNuevoBus.id),
          fecha,
          reglas,
          bReemp ? `Bus ${bReemp.unidad}` : 'El bus de respaldo',
        );
        if (!checkReemp.ok) {
          a.setError(checkReemp.motivo ?? 'El bus de respaldo está en descanso obligatorio.');
          return;
        }
      }
      setBorradorCeldas((prev) => ({
        ...prev,
        [claveCelda(fecha, freqConNuevoBus.id)]: reemplazo,
      }));
      setBorradorConductores((prev) => ({
        ...prev,
        [claveCelda(fecha, freqConNuevoBus.id)]: preseleccionarTripulacionDeBus(reemplazo, fecha, freqConNuevoBus.id),
      }));
      const siguientes = [...stops];
      if (!busSaliente && reemplazo) {
        const idxReemplazo = siguientes.indexOf(reemplazo);
        if (idxReemplazo >= 0) siguientes[idxReemplazo] = '';
      }
      siguientes[idxParada] = nuevoBusId;
      setParadasDia((prev) => ({ ...prev, [fecha]: siguientes.filter(Boolean) }));
      return;
    }

    const otroIdx = stops.indexOf(nuevoBusId);
    const siguientes = [...stops];
    if (otroIdx >= 0) {
      siguientes[otroIdx] = busSaliente;
    }
    siguientes[idxParada] = nuevoBusId;
    setParadasDia((prev) => ({ ...prev, [fecha]: siguientes.filter(Boolean) }));
  }

  const cambiosPendientes = useMemo(() => {
    const lista: Asignacion[] = [];
    for (const fecha of diasVigentes) {
      for (const f of frecuenciasGrupo) {
        if (esSalidaVencida(fecha, f.hora)) continue;
        const k = claveCelda(fecha, f.id);
        const saved = actualesPorCelda.get(k);
        if (saved?.estado === 'PUBLICADO' || saved?.estado === 'EN_RUTA') continue;
        const buscado = k in borradorCeldas ? borradorCeldas[k] : saved?.bus_id ?? '';
        if (!buscado) continue;
        const trip = k in borradorConductores
          ? borradorConductores[k]
          : { conductorId: saved?.conductor_id ?? null, conductorSecundarioId: saved?.conductor_secundario_id ?? null };
        const cambioBus = !saved || buscado !== saved.bus_id;
        const cambioConductor =
          saved !== undefined &&
          (trip.conductorId !== (saved.conductor_id ?? null) ||
            trip.conductorSecundarioId !== (saved.conductor_secundario_id ?? null));
        if (cambioBus || cambioConductor) {
          lista.push({
            id: saved?.id,
            version: saved?.version,
            fecha,
            frecuenciaId: f.id,
            busId: buscado,
            conductorId: trip.conductorId ?? null,
            conductorSecundarioId: trip.conductorSecundarioId ?? null,
          });
        }
      }
    }
    return lista;
  }, [diasVigentes, frecuenciasGrupo, actualesPorCelda, borradorCeldas, borradorConductores, ahoraMs]);

  const borradoresGrupo = useMemo(
    () =>
      (d?.viajes ?? []).filter(
        (v) =>
          v.estado === 'BORRADOR' &&
          Date.parse(v.salida) > ahoraMs &&
          frecuenciasGrupo.some((f) => f.id === v.frecuencia_id) &&
          (esTodos || !grupo || d?.buses.find((b) => b.id === v.bus_id)?.grupo_id === grupo),
      ),
    [d?.viajes, d?.buses, frecuenciasGrupo, grupo, esTodos, ahoraMs],
  );

  const cancelablesGrupo = useMemo(
    () =>
      (d?.viajes ?? []).filter(
        (v) =>
          ['BORRADOR', 'PUBLICADO'].includes(v.estado) &&
          !v.id.startsWith('temp-') &&
          Date.parse(v.salida) > ahoraMs &&
          diasSet.has(v.fecha) &&
          frecuenciasGrupo.some((f) => f.id === v.frecuencia_id) &&
          (esTodos || !grupo || d?.buses.find((b) => b.id === v.bus_id)?.grupo_id === grupo),
      ),
    [d?.viajes, d?.buses, diasSet, frecuenciasGrupo, grupo, esTodos, ahoraMs],
  );

  async function confirmarCancelacion() {
    if (!d || !cancelacionPendiente || accionEnCurso) return;
    setAccionEnCurso('cancelar');
    a.setError('');
    a.setMensaje('');
    try {
      let textoRespuesta = '';
      let clavesLimpiar: string[] = [];
      if (cancelacionPendiente.modo === 'uno') {
        const { viaje } = cancelacionPendiente;
        const r = await guardarOperacion<{ mensaje: string }>(
          'cancelar',
          d.cooperativa.id,
          { id: viaje.id, version: viaje.version },
          'POST',
        );
        textoRespuesta = r.mensaje;
        clavesLimpiar = [claveCelda(viaje.fecha, viaje.frecuencia_id)];
      } else {
        const { viajes } = cancelacionPendiente;
        const r = await guardarOperacion<{
          cancelados: string[];
          omitidosConReservas: number;
          omitidosEstado: number;
          mensaje: string;
        }>(
          'cancelar-lote',
          d.cooperativa.id,
          { viajes: viajes.map((v) => ({ id: v.id, version: v.version })) },
          'POST',
        );
        textoRespuesta = r.mensaje;
        const idsCancelados = new Set(r.cancelados ?? []);
        clavesLimpiar = viajes
          .filter((v) => idsCancelados.has(v.id))
          .map((v) => claveCelda(v.fecha, v.frecuencia_id));
      }

      if (clavesLimpiar.length > 0) {
        setBorradorCeldas((prev) => {
          const next = { ...prev };
          for (const k of clavesLimpiar) delete next[k];
          return next;
        });
        setBorradorConductores((prev) => {
          const next = { ...prev };
          for (const k of clavesLimpiar) delete next[k];
          return next;
        });
      }
      setCancelacionPendiente(null);
      await a.cargar(true);
      a.setMensaje(textoRespuesta);
    } catch (e) {
      setCancelacionPendiente(null);
      a.setError(e instanceof Error ? e.message : 'No se pudo cancelar la salida.');
    } finally {
      setAccionEnCurso(null);
    }
  }

  async function guardarReglaJornada() {
    if (!d || accionEnCurso) return;
    const maxDiasTrabajo = Math.max(1, Math.min(30, Math.round(Number(maxDiasInput) || 5)));
    const diasDescanso = Math.max(0, Math.min(14, Math.round(Number(descansoInput) || 0)));
    const diasParada = Math.max(0, Math.min(14, Math.round(Number(paradaInput) || 0)));
    setAccionEnCurso('regla');
    a.setError('');
    a.setMensaje('');
    try {
      const r = await guardarOperacion<{
        max_dias_trabajo_continuo: number;
        dias_descanso_obligatorio: number;
        dias_parada_programada: number;
        mensaje: string;
      }>('reglas-jornada', d.cooperativa.id, { maxDiasTrabajo, diasDescanso, diasParada }, 'PUT');
      a.setDatos((prev) =>
        prev
          ? {
              ...prev,
              cooperativa: {
                ...prev.cooperativa,
                max_dias_trabajo_continuo: r.max_dias_trabajo_continuo,
                dias_descanso_obligatorio: r.dias_descanso_obligatorio,
                dias_parada_programada: r.dias_parada_programada,
              },
            }
          : prev,
      );
      a.setMensaje(r.mensaje);
    } catch (e) {
      a.setError(e instanceof Error ? e.message : 'No se pudo actualizar la regla de jornada.');
    } finally {
      setAccionEnCurso(null);
    }
  }

  async function generar() {
    if (!d || !grupo || accionEnCurso) return;
    setAccionEnCurso('generar');
    a.setError('');
    a.setMensaje('');
    try {
      const r = await guardarOperacion<{
        propuestas: Asignacion[];
        avisos: string[];
        paradasPorDia?: Record<string, string[]>;
      }>(
        'propuestas',
        d.cooperativa.id,
        {
          desde: a.desde,
          hasta: a.hasta,
          grupoId: esTodos ? null : grupo,
          permitirMezclaGrupos: esTodos,
        },
        'POST',
      );

      setBorradorCeldas((prev) => {
        const next = { ...prev };
        for (const p of r.propuestas) {
          const k = claveCelda(p.fecha, p.frecuenciaId);
          if (!esPublicado(p.fecha, p.frecuenciaId)) {
            next[k] = p.busId;
          }
        }
        return next;
      });
      setBorradorConductores((prev) => {
        const next = { ...prev };
        for (const p of r.propuestas) {
          const k = claveCelda(p.fecha, p.frecuenciaId);
          if (!esPublicado(p.fecha, p.frecuenciaId)) {
            next[k] = {
              conductorId: p.conductorId ?? null,
              conductorSecundarioId: p.conductorSecundarioId ?? null,
            };
          }
        }
        return next;
      });
      if (r.paradasPorDia) setParadasDia(r.paradasPorDia);
      setAvisos(r.avisos ?? []);
      a.setMensaje(
        r.propuestas.length
          ? `${r.propuestas.length} asignaciones generadas con rotación escalonada (${reglas.maxDiasTrabajo}d trabajo · ${reglas.diasDescanso}d descanso · ${reglas.diasParada} parada(s)).`
          : 'Matriz actualizada con la planificación existente.',
      );
    } catch (e) {
      a.setError(e instanceof Error ? e.message : 'No se pudo generar la propuesta.');
    } finally {
      setAccionEnCurso(null);
    }
  }

  async function guardarBorrador() {
    if (!d || !cambiosPendientes.length || accionEnCurso) return;
    const pendientes = cambiosPendientes;
    const datosPrevios = d;
    const borradorPrevio = borradorCeldas;
    const conductoresPrevios = borradorConductores;

    setAccionEnCurso('guardar');
    a.setError('');
    a.setMensaje('');

    a.setDatos((prev) => {
      if (!prev) return prev;
      const viajesSiguientes = [...prev.viajes];
      for (const item of pendientes) {
        const freq = prev.frecuencias.find((f) => f.id === item.frecuenciaId);
        const bus = prev.buses.find((b) => b.id === item.busId);
        const idx = viajesSiguientes.findIndex(
          (v) =>
            (item.id && v.id === item.id) ||
            (v.estado !== 'CANCELADO' && v.fecha === item.fecha && v.frecuencia_id === item.frecuenciaId),
        );
        const optimista: Viaje = {
          id: item.id ?? `temp-${item.fecha}-${item.frecuenciaId}`,
          frecuencia_id: item.frecuenciaId,
          bus_id: item.busId,
          plano_id: bus?.plano_id ?? '',
          conductor_id: item.conductorId ?? null,
          conductor_secundario_id: item.conductorSecundarioId ?? null,
          estado: 'BORRADOR',
          version: (item.version ?? 0) + 1,
          salida: `${item.fecha}T${freq?.hora ?? '00:00'}:00-05:00`,
          llegada: `${item.fecha}T${freq?.hora ?? '00:00'}:00-05:00`,
          liberacion_bus: `${item.fecha}T${freq?.hora ?? '00:00'}:00-05:00`,
          fecha: item.fecha,
          hora: freq?.hora ?? '00:00',
        };
        if (idx >= 0) viajesSiguientes[idx] = { ...viajesSiguientes[idx], ...optimista };
        else viajesSiguientes.push(optimista);
      }
      return { ...prev, viajes: viajesSiguientes };
    });
    setBorradorCeldas({});
    setBorradorConductores({});

    try {
      const r = await guardarOperacion<{ ids: string[]; viajes?: Viaje[]; mensaje: string }>(
        'asignaciones',
        d.cooperativa.id,
        { asignaciones: pendientes, permitirMezclaGrupos: esTodos },
      );

      a.setDatos((prev) => {
        if (!prev) return prev;
        const viajesServidor = r.viajes ?? [];
        const limpios = prev.viajes.filter((v) => !v.id.startsWith('temp-'));
        const mapa = new Map(limpios.map((v) => [v.id, v]));
        for (const vs of viajesServidor) {
          for (const [idExistente, vExistente] of mapa) {
            if (
              idExistente !== vs.id &&
              vExistente.estado !== 'CANCELADO' &&
              vExistente.fecha === vs.fecha &&
              vExistente.frecuencia_id === vs.frecuencia_id
            ) {
              mapa.delete(idExistente);
            }
          }
          mapa.set(vs.id, vs);
        }

        const frecuenciasActualizadas =
          esTodos && viajesServidor.length
            ? prev.frecuencias.map((f) => {
                const gruposNuevos = new Set(f.grupos);
                for (const vs of viajesServidor) {
                  if (vs.frecuencia_id === f.id) {
                    const b = prev.buses.find((x) => x.id === vs.bus_id);
                    if (b?.grupo_id) gruposNuevos.add(b.grupo_id);
                  }
                }
                return gruposNuevos.size !== f.grupos.length ? { ...f, grupos: [...gruposNuevos] } : f;
              })
            : prev.frecuencias;

        return {
          ...prev,
          frecuencias: frecuenciasActualizadas,
          viajes: [...mapa.values()].sort((x, y) => x.salida.localeCompare(y.salida)),
        };
      });
      a.setMensaje(r.mensaje);
    } catch (e) {
      a.setDatos(datosPrevios);
      setBorradorCeldas(borradorPrevio);
      setBorradorConductores(conductoresPrevios);
      a.setError(e instanceof Error ? e.message : 'No se pudo guardar el borrador.');
    } finally {
      setAccionEnCurso(null);
    }
  }

  async function publicarSalidas() {
    if (!d || !borradoresGrupo.length || accionEnCurso) return;
    const objetivos = borradoresGrupo.filter((v) => !v.id.startsWith('temp-'));
    if (!objetivos.length) return;
    const datosPrevios = d;
    const objetivoIds = new Set(objetivos.map((v) => v.id));

    setAccionEnCurso('publicar');
    a.setError('');
    a.setMensaje('');

    a.setDatos((prev) =>
      prev
        ? {
            ...prev,
            viajes: prev.viajes.map((v) =>
              objetivoIds.has(v.id) ? { ...v, estado: 'PUBLICADO', version: v.version + 1 } : v,
            ),
          }
        : prev,
    );

    try {
      const r = await guardarOperacion<{ viajes?: Viaje[]; mensaje: string }>(
        'publicar',
        d.cooperativa.id,
        { viajes: objetivos.map((v) => ({ id: v.id, version: v.version })) },
        'POST',
      );
      if (r.viajes?.length) {
        const porId = new Map(r.viajes.map((v) => [v.id, v]));
        a.setDatos((prev) =>
          prev
            ? {
                ...prev,
                viajes: prev.viajes.map((v) => porId.get(v.id) ?? v),
              }
            : prev,
        );
      }
      setBorradorCeldas({});
      a.setMensaje(r.mensaje);
    } catch (e) {
      a.setDatos(datosPrevios);
      a.setError(e instanceof Error ? e.message : 'No se pudieron publicar las salidas.');
    } finally {
      setAccionEnCurso(null);
    }
  }

  const labelBus = (busId: string) => {
    const b = busesGrupo.find((x) => x.id === busId);
    if (!b) return busId;
    const gNombre = nombreGrupoPorId.get(b.grupo_id);
    return esTodos && gNombre ? `Bus ${b.unidad} · ${b.placa} (${gNombre})` : `Bus ${b.unidad} · ${b.placa}`;
  };

  const puedeGenerar = Boolean(d && grupo && F > 0 && B > 0 && d.permisos.operacion);
  const reglaCambiada =
    maxDiasInput !== reglas.maxDiasTrabajo ||
    descansoInput !== reglas.diasDescanso ||
    paradaInput !== reglas.diasParada;

  return (
    <section className="space-y-3 py-4 text-blue-900">
      <Titulo
        titulo="Hoja de ruta"
        descripcion="Matriz escalonada vigente desde hoy con rotación automática, descanso obligatorio y paradas programadas configurables."
      >
        <SelectorAmbito a={a} />
      </Titulo>
      <Mensajes a={a} />
      {a.error && a.error.toLowerCase().includes('tarifa') && d && (
        <Aviso tipo="alerta">
          <p>
            Cada frecuencia necesita tarifa de ruta completa activa para el grupo del bus asignado y sus clases de asiento (Normal / VIP).{' '}
            <Link
              to={`/cooperativa/configuracion/tarifas?cooperativaId=${encodeURIComponent(d.cooperativa.id)}`}
              className="font-semibold underline underline-offset-2"
            >
              Ir a Configuración → Tarifas →
            </Link>
          </p>
        </Aviso>
      )}

      <div className="grid items-end gap-3 rounded-lg border border-blue-100 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_auto]">
        <Campo nombre="Grupo de buses">
          <select
            className={campo}
            value={grupo}
            onChange={(e) => {
              setGrupo(e.target.value);
              setBorradorCeldas({});
              setParadasDia({});
            }}
          >
            <option value={GRUPO_TODOS}>TODOS (Flota completa · Mixto, VIP y Normal)</option>
            {d?.grupos.map((g) => (
              <option key={g.id} value={g.id}>
                {g.nombre}
                {!g.activo ? ' (Inactivo)' : ''}
              </option>
            ))}
          </select>
        </Campo>
        <Campo nombre="Desde">
          <input
            type="date"
            min={fechaActualEcuador}
            className={campo}
            value={a.desde}
            onChange={(e) => {
              const v = e.target.value < fechaActualEcuador ? fechaActualEcuador : e.target.value;
              a.setDesde(v);
              if (a.hasta < v) a.setHasta(v);
            }}
          />
        </Campo>
        <Campo nombre="Hasta">
          <input
            type="date"
            min={a.desde}
            className={campo}
            value={a.hasta}
            onChange={(e) => a.setHasta(e.target.value < a.desde ? a.desde : e.target.value)}
          />
        </Campo>
        <button
          type="button"
          disabled={!puedeGenerar || accionEnCurso !== null}
          className={primario + ' min-h-9'}
          onClick={() => void generar()}
        >
          <Icono nombre="configuracion" />
          {accionEnCurso === 'generar' ? 'Generando…' : 'Generar'}
        </button>
      </div>

      {d && (
        <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-blue-100 bg-sky-50/50 p-3">
          <div className="min-w-60 max-w-xl">
            <p className="text-sm font-semibold text-[#1002b4]">Regla de rotación, descanso y paradas programadas</p>
            <p className="text-xs text-blue-800">
              Por defecto: máximo <strong>5 días</strong> de trabajo continuo, <strong>2 días</strong> de descanso obligatorio y{' '}
              <strong>2 días de parada</strong> (buses en respaldo por día). Se aplica al generar y al asignar manualmente.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Campo nombre="Máx. días trabajo">
              <input
                type="number"
                min={1}
                max={30}
                className={campo + ' w-24'}
                disabled={!d.permisos.operacion || accionEnCurso !== null}
                value={maxDiasInput}
                onChange={(e) => setMaxDiasInput(Number(e.target.value))}
              />
            </Campo>
            <Campo nombre="Días descanso">
              <input
                type="number"
                min={0}
                max={14}
                className={campo + ' w-24'}
                disabled={!d.permisos.operacion || accionEnCurso !== null}
                value={descansoInput}
                onChange={(e) => setDescansoInput(Number(e.target.value))}
              />
            </Campo>
            <Campo nombre="Días de parada">
              <input
                type="number"
                min={0}
                max={14}
                className={campo + ' w-24'}
                disabled={!d.permisos.operacion || accionEnCurso !== null}
                value={paradaInput}
                onChange={(e) => setParadaInput(Number(e.target.value))}
              />
            </Campo>
            <button
              type="button"
              className={boton}
              disabled={!d.permisos.operacion || !reglaCambiada || accionEnCurso !== null}
              onClick={() => void guardarReglaJornada()}
            >
              <Icono nombre="guardar" />
              {accionEnCurso === 'regla' ? 'Guardando…' : 'Guardar regla'}
            </button>
          </div>
        </div>
      )}

      {esTodos && d && F > 0 && B > 0 && (
        <Aviso tipo="info">
          <p>
            Modo <strong>TODOS</strong> activo: puedes combinar y rotar buses <strong>Mixtos, VIP y Normales</strong> dentro de la matriz escalonada (regla activa: <strong>{reglas.maxDiasTrabajo}d</strong> trabajo / <strong>{reglas.diasDescanso}d</strong> descanso / <strong>{reglas.diasParada}</strong> en parada).
          </p>
        </Aviso>
      )}

      {d && grupo && (F === 0 || B === 0) && (
        <Aviso tipo="alerta">
          <p>
            {F === 0
              ? frecuenciasGrupoBase.length > 0
                ? 'Las frecuencias de las fechas seleccionadas ya cumplieron su horario de hoy. Amplía «Hasta» o crea nuevas frecuencias.'
                : esTodos
                  ? 'La cooperativa no tiene frecuencias activas todavía.'
                  : 'El grupo seleccionado no tiene frecuencias activas. Selecciona «TODOS» o asigna al menos una frecuencia al grupo primero.'
              : 'No hay buses activos con plano de asientos publicado en esta selección.'}
          </p>
        </Aviso>
      )}

      {d && F > 0 && B > 0 && B < minimoRecomendado && (
        <Aviso tipo="alerta">
          <p>
            Para cubrir las <strong>{F}</strong> {F === 1 ? 'frecuencia vigente' : 'frecuencias vigentes'} de forma continua respetando{' '}
            <strong>{reglas.maxDiasTrabajo} días seguidos</strong>, <strong>{reglas.diasDescanso} de descanso</strong> y{' '}
            <strong>{reglas.diasParada} parada(s)</strong> diarias, se recomiendan al menos{' '}
            <strong>{minimoRecomendado} buses activos con plano</strong> (actualmente hay <strong>{B}</strong>). Las franjas sin cupo respetarán la parada programada.
          </p>
        </Aviso>
      )}

      {d && (
        <fieldset disabled={accionEnCurso === 'generar' || !d.permisos.operacion} className="min-w-0 space-y-3">
          <Caja
            titulo="Matriz de asignación vigente (Frecuencias + Paradas × Fechas)"
            icono="calendario"
            accion={
              <span className="text-xs text-slate-600">
                Buses: <strong>{B}</strong> · Frecuencias vigentes: <strong>{F}</strong> · Paradas/día: <strong>{numParadas}</strong>
              </span>
            }
          >
            {F === 0 ? (
              <p className="p-3 text-sm text-slate-600">
                No hay frecuencias vigentes pendientes en este intervalo.
              </p>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead className="bg-blue-50">
                      <tr>
                        <th className="min-w-52 p-2.5">Frecuencia / Parada</th>
                        {diasVigentes.map((dia) => (
                          <th key={dia} className="min-w-44 border-l border-blue-100 p-2.5 text-center capitalize">
                            {etiqueta(dia)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {frecuenciasGrupo.map((f) => (
                        <tr key={f.id} className="border-t border-blue-100">
                          <th className="bg-slate-50/70 p-2.5 align-middle font-normal">
                            <strong className="block text-sm text-[#1002b4]">
                              {f.codigo} · {f.hora}
                            </strong>
                            <span className="block text-xs text-slate-600">{f.ruta}</span>
                            {esTodos && f.grupos.length > 0 && (
                              <span className="mt-1 inline-block rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                                {f.grupos.map((gid) => nombreGrupoPorId.get(gid) ?? '').filter(Boolean).join(' / ')}
                              </span>
                            )}
                          </th>
                          {diasVigentes.map((dia) => {
                            const busSel = busEnCelda(dia, f.id);
                            const guardado = actualesPorCelda.get(claveCelda(dia, f.id));
                            const publicado = esPublicado(dia, f.id);
                            const vencida = esSalidaVencida(dia, f.hora);
                            const bloqueada = publicado || vencida || B === 0;

                            if (vencida && guardado?.estado !== 'EN_RUTA') {
                              return (
                                <td key={dia} className="border-l border-blue-50 bg-slate-50/70 p-2 text-center align-middle">
                                  <span className="inline-flex items-center rounded-full bg-slate-200/80 px-2.5 py-1 text-[11px] font-medium text-slate-600">
                                    Horario cumplido
                                  </span>
                                </td>
                              );
                            }

                            return (
                              <td key={dia} className="border-l border-blue-50 p-1.5 align-middle">
                                <select
                                  aria-label={`${f.codigo} ${dia}`}
                                  disabled={bloqueada}
                                  className={
                                    campo +
                                    (publicado
                                      ? ' border-green-300 bg-green-50 font-semibold text-green-900'
                                      : guardado
                                        ? ' border-blue-300 bg-sky-50/60'
                                        : busSel
                                          ? ' border-amber-300 bg-amber-50/60'
                                          : '')
                                  }
                                  value={busSel}
                                  onChange={(e) => cambiarBusFrecuencia(dia, f.id, e.target.value)}
                                >
                                  {!guardado && <option value="">Sin asignar…</option>}
                                  {busesGrupo.map((b) => {
                                    const base = labelBus(b.id);
                                    const infoDia = estadoBusDiaMap.get(claveBusDia(b.id, dia));
                                    const deshabilitar = Boolean(infoDia && !infoDia.ok && b.id !== busSel);
                                    const textoOpt =
                                      b.id === busSel || !infoDia
                                        ? base
                                        : !infoDia.ok
                                          ? `${base} — ${infoDia.tipo === 'MAX_TRABAJO' ? `Máx. ${reglas.maxDiasTrabajo}d` : 'Descanso obligatorio'}`
                                          : infoDia.rachaPrevia > 0
                                            ? `${base} (${infoDia.rachaPrevia}/${reglas.maxDiasTrabajo} d)`
                                            : base;
                                    return (
                                      <option key={b.id} value={b.id} disabled={deshabilitar}>
                                        {textoOpt}
                                      </option>
                                    );
                                  })}
                                </select>
                                {busSel && (
                                  <div className="mt-1 flex items-center justify-between gap-1 text-[11px]">
                                    {(() => {
                                      const trip = tripulacionEnCelda(dia, f.id);
                                      const n1 = trip.conductorId ? nombreConductorPorId.get(trip.conductorId) : null;
                                      const n2 = trip.conductorSecundarioId ? nombreConductorPorId.get(trip.conductorSecundarioId) : null;
                                      const textoTrip = n1
                                        ? n2
                                          ? `${n1.split(' ')[0]} + ${n2.split(' ')[0]}`
                                          : n1.split(' ')[0]
                                        : n2
                                          ? n2.split(' ')[0]
                                          : 'Sin chofer';
                                      return bloqueada ? (
                                        <span className="truncate text-slate-600" title={[n1, n2].filter(Boolean).join(' · ') || 'Sin chofer'}>
                                          {textoTrip}
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          className="truncate rounded px-1.5 py-0.5 text-left font-medium text-blue-800 hover:bg-blue-50"
                                          title="Cambiar choferes de este viaje"
                                          onClick={() => setCeldaTripulacion({ fecha: dia, freqId: f.id })}
                                        >
                                          Chofer: {textoTrip}
                                        </button>
                                      );
                                    })()}
                                    {guardado?.estado === 'EN_RUTA' ? (
                                      <span className="shrink-0 font-semibold text-blue-700">En ruta</span>
                                    ) : (
                                      <span className="flex shrink-0 items-center gap-1.5">
                                        {publicado && (
                                          <span className="font-semibold text-green-700">Publicada</span>
                                        )}
                                        {guardado &&
                                          ['BORRADOR', 'PUBLICADO'].includes(guardado.estado) &&
                                          !guardado.id.startsWith('temp-') &&
                                          !vencida &&
                                          d.permisos.operacion && (
                                            <button
                                              type="button"
                                              disabled={accionEnCurso !== null}
                                              onClick={() =>
                                                setCancelacionPendiente({
                                                  modo: 'uno',
                                                  viaje: guardado,
                                                  etiqueta: `${etiqueta(dia)} · ${f.codigo} (${f.hora})`,
                                                })
                                              }
                                              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-40"
                                              title="Cancelar esta salida (solo si no tiene reservas activas)"
                                            >
                                              Cancelar
                                            </button>
                                          )}
                                      </span>
                                    )}
                                  </div>
                                )}
                                {!busSel && (guardado?.estado === 'EN_RUTA' ? (
                                  <span className="mt-1 block text-center text-[11px] font-semibold text-blue-700">
                                    En ruta
                                  </span>
                                ) : publicado ? (
                                  <span className="mt-1 block text-center text-[11px] font-semibold text-green-700">
                                    Publicada
                                  </span>
                                ) : null)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}

                      {Array.from({ length: numParadas }, (_, idx) => (
                        <tr key={`parada-${idx}`} className="border-t border-amber-100 bg-amber-50/25">
                          <th className="p-2.5 align-middle font-semibold text-amber-900">
                            <span className="inline-flex items-center gap-1.5">
                              <Icono nombre="reloj" className="size-4 text-amber-600" />
                              Parada {idx + 1}
                            </span>
                            <span className="block text-[11px] font-normal text-amber-800/80">
                              Bus en descanso / respaldo
                            </span>
                          </th>
                          {diasVigentes.map((dia) => {
                            const stops = paradasDelDia(dia);
                            const busStop = stops[idx] ?? '';
                            return (
                              <td key={dia} className="border-l border-amber-100 p-1.5 align-middle">
                                <select
                                  aria-label={`Parada ${idx + 1} ${dia}`}
                                  disabled={B === 0}
                                  className={campo + ' border-amber-200 bg-amber-50/70 text-amber-950'}
                                  value={busStop}
                                  onChange={(e) => cambiarBusParada(dia, idx, e.target.value)}
                                >
                                  <option value="">Disponible</option>
                                  {busesGrupo.map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {labelBus(b.id)}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-3 md:hidden">
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {diasVigentes.map((dia) => (
                      <button
                        key={dia}
                        type="button"
                        className={
                          'shrink-0 rounded-md px-3 py-2 text-xs capitalize ' +
                          (diaMovil === dia ? 'bg-blue-700 font-semibold text-white' : 'bg-blue-50 text-blue-900')
                        }
                        onClick={() => setDiaMovil(dia)}
                      >
                        {etiqueta(dia)}
                      </button>
                    ))}
                  </div>

                  {frecuenciasGrupo.map((f) => {
                    const busSel = busEnCelda(diaMovil, f.id);
                    const guardado = actualesPorCelda.get(claveCelda(diaMovil, f.id));
                    const publicado = esPublicado(diaMovil, f.id);
                    const vencida = esSalidaVencida(diaMovil, f.hora);
                    return (
                      <div key={f.id} className="rounded-md border border-blue-100 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <strong className="text-sm text-[#1002b4]">
                            {f.codigo} · {f.hora}
                          </strong>
                          {guardado ? (
                            <Estado valor={guardado.estado} />
                          ) : vencida ? (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                              Cumplida
                            </span>
                          ) : null}
                        </div>
                        <p className="mb-1.5 text-xs text-slate-600">{f.ruta}</p>
                        {!(vencida && guardado?.estado !== 'EN_RUTA') && (
                          <>
                            <select
                              aria-label={`${f.codigo} ${diaMovil}`}
                              disabled={publicado || vencida || B === 0}
                              className={campo}
                              value={busSel}
                              onChange={(e) => cambiarBusFrecuencia(diaMovil, f.id, e.target.value)}
                            >
                              {!guardado && <option value="">Sin asignar…</option>}
                              {busesGrupo.map((b) => {
                                const base = labelBus(b.id);
                                const infoDia = estadoBusDiaMap.get(claveBusDia(b.id, diaMovil));
                                return (
                                  <option
                                    key={b.id}
                                    value={b.id}
                                    disabled={Boolean(infoDia && !infoDia.ok && b.id !== busSel)}
                                  >
                                    {infoDia && !infoDia.ok && b.id !== busSel
                                      ? `${base} — ${infoDia.tipo === 'MAX_TRABAJO' ? `Máx. ${reglas.maxDiasTrabajo}d` : 'Descanso'}`
                                      : base}
                                  </option>
                                );
                              })}
                            </select>
                            {busSel && !(publicado || vencida) && (
                              <button
                                type="button"
                                className="mt-1.5 text-xs font-medium text-blue-800 underline"
                                onClick={() => setCeldaTripulacion({ fecha: diaMovil, freqId: f.id })}
                              >
                                {(() => {
                                  const trip = tripulacionEnCelda(diaMovil, f.id);
                                  const n1 = trip.conductorId ? nombreConductorPorId.get(trip.conductorId) : null;
                                  const n2 = trip.conductorSecundarioId ? nombreConductorPorId.get(trip.conductorSecundarioId) : null;
                                  return n1 || n2
                                    ? `Tripulación: ${[n1, n2].filter(Boolean).join(' + ')}`
                                    : 'Asignar choferes al viaje';
                                })()}
                              </button>
                            )}
                            {guardado &&
                              ['BORRADOR', 'PUBLICADO'].includes(guardado.estado) &&
                              !guardado.id.startsWith('temp-') &&
                              !vencida &&
                              d.permisos.operacion && (
                                <button
                                  type="button"
                                  disabled={accionEnCurso !== null}
                                  onClick={() =>
                                    setCancelacionPendiente({
                                      modo: 'uno',
                                      viaje: guardado,
                                      etiqueta: `${etiqueta(diaMovil)} · ${f.codigo} (${f.hora})`,
                                    })
                                  }
                                  className="mt-1.5 block text-xs font-medium text-red-700 underline disabled:opacity-40"
                                >
                                  Cancelar salida
                                </button>
                              )}
                          </>
                        )}
                      </div>
                    );
                  })}

                  {Array.from({ length: numParadas }, (_, idx) => {
                    const stops = paradasDelDia(diaMovil);
                    return (
                      <div key={`m-parada-${idx}`} className="rounded-md border border-amber-200 bg-amber-50/40 p-2.5">
                        <strong className="text-sm text-amber-900">Parada {idx + 1}</strong>
                        <select
                          aria-label={`Parada ${idx + 1} ${diaMovil}`}
                          disabled={B === 0}
                          className={campo + ' mt-1 border-amber-200'}
                          value={stops[idx] ?? ''}
                          onChange={(e) => cambiarBusParada(diaMovil, idx, e.target.value)}
                        >
                          <option value="">Disponible</option>
                          {busesGrupo.map((b) => (
                            <option key={b.id} value={b.id}>
                              {labelBus(b.id)}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Caja>

          {avisos.length > 0 && (
            <Aviso tipo="alerta">
              {avisos.slice(0, 10).map((x, i) => (
                <p key={i}>{x}</p>
              ))}
            </Aviso>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-100 bg-gradient-to-r from-sky-50 to-blue-50 p-3">
            <div className="flex items-center gap-3">
              <span className="flex size-11 items-center justify-center rounded-full bg-blue-600 text-white">
                <Icono nombre="documento" className="size-6" />
              </span>
              <div>
                <strong>
                  Borrador · {cambiosPendientes.length} por guardar · {borradoresGrupo.length} listas para publicar
                </strong>
                <p className="text-xs">
                  {accionEnCurso === 'guardar'
                    ? 'Guardando en lote…'
                    : accionEnCurso === 'publicar'
                      ? 'Publicando salidas en lote…'
                      : `Turnos validados: máx. ${reglas.maxDiasTrabajo}d trabajo · ${reglas.diasDescanso}d descanso · ${reglas.diasParada} parada(s).`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {d.permisos.operacion && cancelablesGrupo.length > 0 && (
                <button
                  type="button"
                  className={boton + ' border-red-300 text-red-700 hover:bg-red-50'}
                  disabled={accionEnCurso !== null}
                  onClick={() => setCancelacionPendiente({ modo: 'lote', viajes: cancelablesGrupo })}
                >
                  <Icono nombre="cerrar" className="size-4" />
                  Cancelar salidas ({cancelablesGrupo.length})
                </button>
              )}
              <button
                type="button"
                className={boton}
                disabled={accionEnCurso !== null || !cambiosPendientes.length}
                onClick={() => void guardarBorrador()}
              >
                <Icono nombre="guardar" />
                {accionEnCurso === 'guardar' ? 'Guardando…' : 'Guardar borrador'}
              </button>
              <button
                type="button"
                className={primario}
                disabled={accionEnCurso !== null || !borradoresGrupo.length || cambiosPendientes.length > 0}
                onClick={() => void publicarSalidas()}
              >
                <Icono nombre="subir" />
                {accionEnCurso === 'publicar' ? 'Publicando…' : 'Publicar salidas'}
              </button>
            </div>
          </div>

          {d.viajesHistorial && d.viajesHistorial.length > 0 && (
            <details className="rounded-lg border border-slate-200 bg-white p-3">
              <summary className="cursor-pointer text-sm font-semibold text-slate-700">
                Historial reciente de salidas cumplidas ({d.viajesHistorial.length}) — ya retiradas de la hoja de ruta activa
              </summary>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-2">Fecha</th>
                      <th className="p-2">Hora</th>
                      <th className="p-2">Frecuencia</th>
                      <th className="p-2">Unidad</th>
                      <th className="p-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.viajesHistorial.map((h) => {
                      const f = d.frecuencias.find((x) => x.id === h.frecuencia_id);
                      const b = d.buses.find((x) => x.id === h.bus_id);
                      return (
                        <tr key={h.id} className="border-t border-slate-100">
                          <td className="p-2">{h.fecha}</td>
                          <td className="p-2 font-semibold">{h.hora}</td>
                          <td className="p-2">{f ? `${f.codigo} · ${f.ruta}` : 'Frecuencia'}</td>
                          <td className="p-2">{b ? `Bus ${b.unidad} · ${b.placa}` : h.bus_id}</td>
                          <td className="p-2">
                            <Estado valor={h.estado} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </fieldset>
      )}

      {d && celdaTripulacion && (() => {
        const { fecha, freqId } = celdaTripulacion;
        const freq = d.frecuencias.find((f) => f.id === freqId);
        const busId = busEnCelda(fecha, freqId);
        const bus = d.buses.find((b) => b.id === busId);
        const trip = tripulacionEnCelda(fecha, freqId);
        const k = claveCelda(fecha, freqId);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="titulo-tripulacion-viaje"
            className="fixed inset-0 z-50 grid place-items-center bg-slate-950/45 p-4"
          >
            <div className="w-full max-w-md rounded-xl border border-blue-100 bg-white p-5 text-blue-950 shadow-2xl">
              <h2 id="titulo-tripulacion-viaje" className="text-lg font-bold text-[#1002b4]">
                Tripulación de la salida
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                {etiqueta(fecha)} · {freq?.codigo} ({freq?.hora}) · Bus {bus?.unidad}
              </p>
              <p className="mt-2 rounded bg-blue-50 p-2 text-xs text-blue-900">
                Este ajuste aplica solo a este viaje y no altera la tripulación titular del bus.
              </p>
              <div className="mt-4 space-y-3">
                <Campo nombre="Conductor principal">
                  <select
                    className={campo}
                    value={trip.conductorId ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setBorradorConductores((prev) => ({
                        ...prev,
                        [k]: {
                          conductorId: val,
                          conductorSecundarioId: trip.conductorSecundarioId === val ? null : trip.conductorSecundarioId,
                        },
                      }));
                    }}
                  >
                    <option value="">Sin conductor principal</option>
                    {d.conductores.map((c) => {
                      const estado = c.id === trip.conductorId ? 'OK' : estadoConductorEnCelda(c.id, fecha, freqId);
                      const deshabilitado = estado !== 'OK' || c.id === trip.conductorSecundarioId;
                      return (
                        <option key={c.id} value={c.id} disabled={deshabilitado}>
                          {c.nombre}
                          {estado === 'DESCANSO' ? ' — En descanso' : estado === 'OCUPADO' ? ' — Ocupado en otro viaje' : c.id === trip.conductorSecundarioId ? ' — Asignado como relevo' : ''}
                        </option>
                      );
                    })}
                  </select>
                </Campo>
                <Campo nombre="Segundo conductor / relevo (opcional)">
                  <select
                    className={campo}
                    value={trip.conductorSecundarioId ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null;
                      setBorradorConductores((prev) => ({
                        ...prev,
                        [k]: {
                          conductorId: trip.conductorId === val ? null : trip.conductorId,
                          conductorSecundarioId: val,
                        },
                      }));
                    }}
                  >
                    <option value="">Sin segundo conductor</option>
                    {d.conductores.map((c) => {
                      const estado = c.id === trip.conductorSecundarioId ? 'OK' : estadoConductorEnCelda(c.id, fecha, freqId);
                      const deshabilitado = estado !== 'OK' || c.id === trip.conductorId;
                      return (
                        <option key={c.id} value={c.id} disabled={deshabilitado}>
                          {c.nombre}
                          {estado === 'DESCANSO' ? ' — En descanso' : estado === 'OCUPADO' ? ' — Ocupado en otro viaje' : c.id === trip.conductorId ? ' — Asignado como principal' : ''}
                        </option>
                      );
                    })}
                  </select>
                </Campo>
              </div>
              <div className="mt-5 flex flex-wrap justify-between gap-2">
                {bus && (bus.conductor_principal_id || bus.conductor_secundario_id) ? (
                  <button
                    type="button"
                    className={boton}
                    onClick={() =>
                      setBorradorConductores((prev) => ({
                        ...prev,
                        [k]: preseleccionarTripulacionDeBus(bus.id, fecha, freqId),
                      }))
                    }
                  >
                    Restaurar titular del bus
                  </button>
                ) : <span />}
                <button
                  type="button"
                  className={primario}
                  onClick={() => setCeldaTripulacion(null)}
                >
                  Listo
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {cancelacionPendiente && (
        <Confirmacion
          titulo={
            cancelacionPendiente.modo === 'uno'
              ? 'Cancelar salida'
              : `Cancelar ${cancelacionPendiente.viajes.length} salidas`
          }
          accion={
            cancelacionPendiente.modo === 'uno'
              ? 'Confirmar cancelación'
              : 'Cancelar salidas elegibles'
          }
          ocupado={accionEnCurso === 'cancelar'}
          cerrar={() => setCancelacionPendiente(null)}
          confirmar={() => void confirmarCancelacion()}
        >
          {cancelacionPendiente.modo === 'uno' ? (
            <p>
              Se cancelará la salida <strong>{cancelacionPendiente.etiqueta}</strong>. Solo se
              puede cancelar si no tiene reservas pendientes o confirmadas. Podrás volver a
              asignar y publicar un viaje nuevo en esa celda.
            </p>
          ) : (
            <p>
              Se cancelarán hasta <strong>{cancelacionPendiente.viajes.length}</strong> salidas en
              borrador o publicadas del rango visible. Las salidas que ya tengan reservas activas o
              estén en ruta se conservarán intactas.
            </p>
          )}
        </Confirmacion>
      )}
    </section>
  );
}
