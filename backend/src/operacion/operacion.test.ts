import { detectarConflictosEnLote } from './loteAsignaciones';
import { cobertura } from './consultasExtras';
import {
  REGLAS_JORNADA_DEFECTO,
  busPuedeTrabajarDia,
  evaluarFechasBus,
  normalizarReglasJornada,
  planificarRotacionEscalonada,
  validarJornadasBuses,
  validarParadasDiarias,
} from './reglasJornada';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { crearOperacionRouter } from './router';
import { fecha, hora, rango, paradas, moneda } from './validacion';
test('operación: fechas, horas y períodos estrictos',()=>{assert.equal(fecha('2026-11-16'),'2026-11-16');for(const f of ['2026-02-30','2026-13-01','16/11/2026',''])assert.throws(()=>fecha(f));assert.equal(hora('23:59'),'23:59');assert.throws(()=>hora('24:00'));assert.throws(()=>rango('2026-11-30','2026-11-01'));assert.throws(()=>rango('2026-01-01','2026-02-15'));});
test('operación: paradas únicas, tiempos crecientes e importes sin fracciones de centavo',()=>{assert.equal(paradas([{terminalId:'origen',minutos:0},{terminalId:'destino',minutos:60}]).length,2);assert.throws(()=>paradas([{terminalId:'uno',minutos:0},{terminalId:'uno',minutos:60}]));assert.throws(()=>paradas([{terminalId:'uno',minutos:1},{terminalId:'dos',minutos:60}]));assert.throws(()=>paradas([{terminalId:'uno',minutos:0},{terminalId:'dos',minutos:0}]));assert.equal(moneda('47.60'),4760);for(const v of ['-1','2.001','Infinity','1e3'])assert.throws(()=>moneda(v));});
test('política: exige cobertura continua desde cero hasta infinito',()=>{assert.equal(cobertura([{minutos_desde:0,minutos_hasta:240,porcentaje_bp:0},{minutos_desde:240,minutos_hasta:null,porcentaje_bp:5000}]),true);assert.equal(cobertura([{minutos_desde:240,minutos_hasta:null,porcentaje_bp:5000}]),false);assert.equal(cobertura([{minutos_desde:0,minutos_hasta:null,porcentaje_bp:null}]),false);assert.equal(cobertura([{minutos_desde:0,minutos_hasta:240,porcentaje_bp:2500}]),false);});

test('asignaciones: detecta duplicados y solapamientos, incluso al cruzar medianoche', () => {
  const primera = {
    frecuenciaId: 'f1', busId: 'b1', conductor: 'c1', dia: '2027-01-01',
    salida: '2027-01-01T23:30:00-05:00', liberacion: '2027-01-02T00:30:00-05:00',
  };
  const siguiente = {
    frecuenciaId: 'f2', busId: 'b2', conductor: 'c2', dia: '2027-01-02',
    salida: '2027-01-02T00:00:00-05:00', liberacion: '2027-01-02T01:30:00-05:00',
  };
  assert.throws(() => detectarConflictosEnLote([primera, { ...primera, busId: 'b2' }]), /misma frecuencia/);
  assert.throws(() => detectarConflictosEnLote([primera, { ...siguiente, busId: 'b1' }]), /bus tiene/);
  assert.throws(() => detectarConflictosEnLote([primera, { ...siguiente, conductor: 'c1' }]), /conductor tiene/);
  assert.doesNotThrow(() => detectarConflictosEnLote([primera, siguiente]));
  assert.doesNotThrow(() => detectarConflictosEnLote([
    primera, { ...siguiente, busId: 'b1', conductor: 'c1', salida: primera.liberacion },
  ]));
});

test('asignaciones: segundo conductor valida persona distinta y cruce entre roles en viajes solapados', () => {
  const base = {
    frecuenciaId: 'f1', busId: 'b1', conductor: 'c1', conductorSecundario: 'c2', dia: '2027-01-01',
    salida: '2027-01-01T08:00:00-05:00', liberacion: '2027-01-01T12:00:00-05:00',
  };
  assert.throws(
    () => detectarConflictosEnLote([{ ...base, conductorSecundario: 'c1' }]),
    /personas distintas/,
  );
  assert.throws(
    () => detectarConflictosEnLote([
      base,
      {
        frecuenciaId: 'f2', busId: 'b2', conductor: 'c3', conductorSecundario: 'c1', dia: '2027-01-01',
        salida: '2027-01-01T10:00:00-05:00', liberacion: '2027-01-01T14:00:00-05:00',
      },
    ]),
    /conductor tiene/,
  );
  assert.throws(
    () => detectarConflictosEnLote([
      base,
      {
        frecuenciaId: 'f2', busId: 'b2', conductor: 'c2', conductorSecundario: 'c4', dia: '2027-01-01',
        salida: '2027-01-01T11:30:00-05:00', liberacion: '2027-01-01T13:30:00-05:00',
      },
    ]),
    /conductor tiene/,
  );
  assert.doesNotThrow(() => detectarConflictosEnLote([
    base,
    {
      frecuenciaId: 'f2', busId: 'b2', conductor: 'c2', conductorSecundario: 'c1', dia: '2027-01-01',
      salida: base.liberacion, liberacion: '2027-01-01T16:00:00-05:00',
    },
  ]));
});

test('jornadas: regla por defecto 5 días seguidos y 2 de descanso obligatorio', () => {
  assert.deepEqual(normalizarReglasJornada(null), { maxDiasTrabajo: 5, diasDescanso: 2, diasParada: 2 });
  assert.equal(
    evaluarFechasBus(['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'], REGLAS_JORNADA_DEFECTO).ok,
    true,
  );
  const sexto = evaluarFechasBus(
    ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'],
    REGLAS_JORNADA_DEFECTO,
  );
  assert.equal(sexto.ok, false);
  if (!sexto.ok) assert.equal(sexto.tipo, 'MAX_TRABAJO');

  // Trabaja 5 días, descansa solo 1 día (06) e intenta volver el 07 -> rechazado
  const unDescanso = evaluarFechasBus(
    ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-07'],
    REGLAS_JORNADA_DEFECTO,
  );
  assert.equal(unDescanso.ok, false);
  if (!unDescanso.ok) assert.equal(unDescanso.tipo, 'DESCANSO_OBLIGATORIO');

  // Trabaja 5 días, descansa 2 días (06, 07) y retoma el 08 -> válido
  assert.equal(
    evaluarFechasBus(
      ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-08'],
      REGLAS_JORNADA_DEFECTO,
    ).ok,
    true,
  );

  // Descanso anticipado tras 3 días reinicia racha sin requerir los 2 días de tope máximo
  assert.equal(
    evaluarFechasBus(
      ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09'],
      REGLAS_JORNADA_DEFECTO,
    ).ok,
    true,
  );
});

test('jornadas: reglas configurables personalizadas y continuidad con historial previo', () => {
  const custom = { maxDiasTrabajo: 4, diasDescanso: 1, diasParada: 2 };
  const previas = new Set(['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04']);
  const quinto = busPuedeTrabajarDia(previas, '2027-02-05', custom, 'Bus 003');
  assert.equal(quinto.ok, false);
  assert.match(quinto.motivo ?? '', /Bus 003.*4 día/);

  const trasDescanso = busPuedeTrabajarDia(previas, '2027-02-06', custom, 'Bus 003');
  assert.equal(trasDescanso.ok, true);

  assert.throws(
    () =>
      validarJornadasBuses(
        new Map([['b1', new Set(['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04'])]]),
        new Map([['b1', new Set(['2027-03-05', '2027-03-06'])]]),
        new Map([['b1', 'Bus 001']]),
        { maxDiasTrabajo: 5, diasDescanso: 2 },
      ),
    /Bus 001.*5 días/,
  );

  // Validación de paradas programadas diarias (2 buses mínimo de respaldo sobre flota de 8 -> máx 6 operando/día)
  assert.throws(
    () =>
      validarParadasDiarias(
        new Map([['2027-03-01', new Set(['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'])]]),
        8,
        { diasParada: 2 },
      ),
    /parada programada/,
  );
  assert.doesNotThrow(() =>
    validarParadasDiarias(
      new Map([['2027-03-01', new Set(['b1', 'b2', 'b3', 'b4', 'b5', 'b6'])]]),
      8,
      { diasParada: 2 },
    ),
  );
});

test('planificación escalonada: rota diagonalmente respetando 5 trabajo, 2 descanso y 2 paradas', () => {
  const buses = Array.from({ length: 8 }, (_, i) => ({
    id: `b${i + 1}`,
    unidad: `00${i + 1}`,
    grupo_id: 'g1',
    plano_id: `p${i + 1}`,
  }));
  const frecuencias = Array.from({ length: 7 }, (_, i) => ({
    id: `f${i + 1}`,
    codigo: `FRE-00${i + 1}`,
    hora: `${String(6 + i).padStart(2, '0')}:00`,
    duracion: 60,
    grupos: ['g1'],
  }));
  const dias = Array.from({ length: 7 }, (_, i) => `2027-04-0${i + 1}`);
  const plan = planificarRotacionEscalonada({
    dias,
    frecuencias,
    buses,
    reglas: REGLAS_JORNADA_DEFECTO,
    fechasExistentesPorBus: new Map(),
    conflictos: [],
    indisponibilidades: [],
    descansosPorGrupo: new Map(),
    permitirMezclaGrupos: false,
    grupoId: null,
    ahoraMs: Date.parse('2027-03-31T00:00:00Z'),
  });

  // Cada día deben quedar al menos 2 buses en parada / respaldo (de 8 buses, máximo 6 en operación)
  for (const d of dias) {
    assert.ok(plan.paradasPorDia[d].length >= 2, `Paradas insuficientes el ${d}`);
  }

  // Verificar que ningún bus supera la regla 5/2 y que el primer bus se desplaza escalonadamente el día 2
  const porBus = new Map<string, Set<string>>();
  for (const p of plan.propuestas) {
    if (!porBus.has(p.busId)) porBus.set(p.busId, new Set());
    porBus.get(p.busId)!.add(p.fecha);
  }
  for (const [, fset] of porBus) {
    assert.equal(evaluarFechasBus(fset, REGLAS_JORNADA_DEFECTO).ok, true);
  }

  const busDia1F1 = plan.propuestas.find((p) => p.fecha === '2027-04-01' && p.frecuenciaId === 'f1')?.busId;
  const busDia2F2 = plan.propuestas.find((p) => p.fecha === '2027-04-02' && p.frecuenciaId === 'f2')?.busId;
  assert.ok(busDia1F1 && busDia2F2);
  assert.equal(busDia1F1, busDia2F2, 'El desplazamiento diagonal debe mover el bus de FRE-001 día 1 a FRE-002 día 2');
});

test('rueda completa y continuidad semanal: incluye los 8 buses sin excluir ninguno y continúa desde el domingo', () => {
  const grupos = ['g-normal', 'g-vip', 'g-mixto'];
  const buses = Array.from({ length: 8 }, (_, i) => ({
    id: `b${i + 1}`,
    unidad: `00${i + 1}`,
    grupo_id: grupos[i % 3],
    plano_id: `p${i + 1}`,
  }));
  const frecuencias = Array.from({ length: 5 }, (_, i) => ({
    id: `f${i + 1}`,
    codigo: `FRE-00${i + 1}`,
    hora: `${String(6 + i).padStart(2, '0')}:00`,
    duracion: 60,
    grupos: [grupos[i % 3]],
  }));
  const semana1 = Array.from({ length: 7 }, (_, i) => `2027-05-0${i + 1}`);
  const plan1 = planificarRotacionEscalonada({
    dias: semana1,
    frecuencias,
    buses,
    reglas: REGLAS_JORNADA_DEFECTO,
    fechasExistentesPorBus: new Map(),
    conflictos: [],
    indisponibilidades: [],
    descansosPorGrupo: new Map(),
    permitirMezclaGrupos: true,
    grupoId: null,
    ahoraMs: Date.parse('2027-04-30T00:00:00Z'),
  });

  // Todos los 8 buses participan durante la semana (ninguno queda excluido)
  const busesUsados = new Set(plan1.propuestas.map((p) => p.busId));
  assert.equal(busesUsados.size, 8);

  // Progresión diagonal exacta días 1 -> 2 -> 3
  assert.deepEqual(
    plan1.propuestas.filter((p) => p.fecha === '2027-05-01').map((p) => p.busId),
    ['b1', 'b2', 'b3', 'b4', 'b5'],
  );
  assert.deepEqual(plan1.paradasPorDia['2027-05-01'], ['b6', 'b7', 'b8']);
  assert.deepEqual(
    plan1.propuestas.filter((p) => p.fecha === '2027-05-02').map((p) => p.busId),
    ['b8', 'b1', 'b2', 'b3', 'b4'],
  );
  assert.deepEqual(plan1.paradasPorDia['2027-05-02'], ['b5', 'b6', 'b7']);
  assert.deepEqual(
    plan1.propuestas.filter((p) => p.fecha === '2027-05-03').map((p) => p.busId),
    ['b7', 'b8', 'b1', 'b2', 'b3'],
  );
  assert.deepEqual(plan1.paradasPorDia['2027-05-03'], ['b4', 'b5', 'b6']);

  // Continuidad desde el último día (domingo 2027-05-07) hacia la semana siguiente (2027-05-08..)
  const domingo = '2027-05-07';
  const porFreqDomingo = new Map<string, string>();
  for (const p of plan1.propuestas.filter((x) => x.fecha === domingo)) {
    porFreqDomingo.set(p.frecuenciaId, p.busId);
  }
  const ultimaFechaPorBus = new Map<string, string>();
  const fechasExistentesPorBus = new Map<string, Set<string>>();
  for (const p of plan1.propuestas) {
    if (!fechasExistentesPorBus.has(p.busId)) fechasExistentesPorBus.set(p.busId, new Set());
    fechasExistentesPorBus.get(p.busId)!.add(p.fecha);
    const prev = ultimaFechaPorBus.get(p.busId) ?? '';
    if (p.fecha > prev) ultimaFechaPorBus.set(p.busId, p.fecha);
  }

  const semana2 = Array.from({ length: 7 }, (_, i) => `2027-05-${String(8 + i).padStart(2, '0')}`);
  const plan2 = planificarRotacionEscalonada({
    dias: semana2,
    frecuencias,
    buses,
    reglas: REGLAS_JORNADA_DEFECTO,
    fechasExistentesPorBus,
    conflictos: [],
    indisponibilidades: [],
    descansosPorGrupo: new Map(),
    permitirMezclaGrupos: true,
    grupoId: null,
    ultimoDiaPrevio: { fecha: domingo, porFrecuencia: porFreqDomingo, ultimaFechaPorBus },
    ahoraMs: Date.parse('2027-04-30T00:00:00Z'),
  });

  const lunesF1 = plan2.propuestas.find((p) => p.fecha === '2027-05-08' && p.frecuenciaId === 'f1')?.busId;
  const lunesF2 = plan2.propuestas.find((p) => p.fecha === '2027-05-08' && p.frecuenciaId === 'f2')?.busId;
  const domingoParadas = plan1.paradasPorDia[domingo];
  assert.equal(lunesF1, domingoParadas[domingoParadas.length - 1], 'Lunes F1 debe recibir al último bus de Parada del domingo');
  assert.equal(lunesF2, porFreqDomingo.get('f1'), 'Lunes F2 debe recibir al bus que estuvo en F1 el domingo');
  assert.equal(new Set(plan2.propuestas.map((p) => p.busId)).size, 8);
});

test('asignaciones: valida lote amplio sin solapes y detecta cruce en la ultima fila', () => {
  const loteValido = Array.from({ length: 120 }, (_, i) => {
    const horaIni = String((i % 20)).padStart(2, '0');
    const dia = `2027-06-${String(Math.floor(i / 20) + 1).padStart(2, '0')}`;
    const ini = `${dia}T${horaIni}:00:00-05:00`;
    const fin = new Date(Date.parse(ini) + 50 * 60_000).toISOString();
    return {
      frecuenciaId: `f-${i % 10}`,
      busId: `b-${i}`,
      conductor: `c-${i}`,
      conductorSecundario: `cs-${i}`,
      dia,
      salida: ini,
      liberacion: fin,
    };
  });
  // Ajustar frecuenciaId única por día en el lote válido
  const loteSinDuplicados = loteValido.map((item, idx) => ({
    ...item,
    frecuenciaId: `f-${idx}`,
  }));
  assert.doesNotThrow(() => detectarConflictosEnLote(loteSinDuplicados));

  const conCruceFinal = [
    ...loteSinDuplicados,
    {
      frecuenciaId: 'f-extra',
      busId: 'b-extra',
      conductor: 'c-libre',
      conductorSecundario: loteSinDuplicados[0].conductor,
      dia: loteSinDuplicados[0].dia,
      salida: loteSinDuplicados[0].salida,
      liberacion: loteSinDuplicados[0].liberacion,
    },
  ];
  assert.throws(() => detectarConflictosEnLote(conCruceFinal), /conductor tiene/);
});

test('operacion cancelar-lote: valida entrada y omite viajes con reservas activas', async () => {
  const coopId = randomUUID();
  const idLibre = randomUUID();
  const idReservado = randomUUID();
  const actualizados: string[][] = [];

  const mockDb = {
    query: async (sql: string, valores: unknown[] = []) => {
      if (sql.includes('FROM transporte.cooperativas')) {
        return { rows: [{ id: coopId, nombre: 'Coop Test', bloqueada: false }], rowCount: 1 };
      }
      if (sql.includes('pg_advisory_xact_lock')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('SELECT id,estado,version FROM transporte.viajes')) {
        return {
          rows: [
            { id: idLibre, estado: 'PUBLICADO', version: 2 },
            { id: idReservado, estado: 'PUBLICADO', version: 1 },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM transporte.reservas')) {
        return { rows: [{ viaje_id: idReservado }], rowCount: 1 };
      }
      if (sql.includes("UPDATE transporte.viajes SET estado='CANCELADO'")) {
        actualizados.push(valores[1] as string[]);
        return { rows: [], rowCount: (valores[1] as string[]).length };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;

  const app = express();
  app.use('/api/operacion', crearOperacionRouter(async (_req, fn) => fn(mockDb)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/operacion`;

  try {
    const vacio = await fetch(`${base}/cancelar-lote`, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' },
      body: JSON.stringify({ viajes: [] }),
    });
    assert.equal(vacio.status, 422);

    const ok = await fetch(`${base}/cancelar-lote`, {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' },
      body: JSON.stringify({
        viajes: [
          { id: idLibre, version: 2 },
          { id: idReservado, version: 1 },
        ],
      }),
    });
    assert.equal(ok.status, 200);
    const cuerpo = await ok.json();
    assert.deepEqual(cuerpo.cancelados, [idLibre]);
    assert.equal(cuerpo.omitidosConReservas, 1);
    assert.equal(actualizados.length, 1);
    assert.deepEqual(actualizados[0], [idLibre]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});
