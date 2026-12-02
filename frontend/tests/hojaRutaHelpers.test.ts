import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estadoConductorEnCelda,
  preseleccionarTripulacionDeBus,
} from '../src/features/operacion/hojaRutaHelpers.ts';
import type { Bus, Frecuencia } from '../src/features/operacion/api.ts';

const FREQ_A: Frecuencia = {
  id: 'f1',
  codigo: 'FRE-01',
  hora: '08:00',
  resolucion: 'ANT-1',
  tipo: 'DIRECTO',
  activa: true,
  version: 1,
  ruta_id: 'r1',
  ruta: 'Ambato -> Quito',
  paradas: [
    { terminalId: 't1', minutos: 0, orden: 0, ciudad: 'Ambato', terminal: 'Ingahurco' },
    { terminalId: 't2', minutos: 120, orden: 1, ciudad: 'Quito', terminal: 'Quitumbe' },
  ],
  grupos: ['g1'],
  usada: false,
};

const FREQ_B: Frecuencia = {
  ...FREQ_A,
  id: 'f2',
  codigo: 'FRE-02',
  hora: '09:00',
};

const BUS_1: Bus = {
  id: 'b1',
  unidad: '01',
  placa: 'TAA-0001',
  grupo_id: 'g1',
  activo: true,
  plano_id: 'p1',
  conductor_principal_id: 'c1',
  conductor_secundario_id: 'c2',
};

test('hojaRutaHelpers detecta descanso, ocupacion y preselecciona tripulacion disponible', () => {
  const ctxBase = {
    frecuencias: [FREQ_A, FREQ_B],
    viajes: [],
    indisponibilidadesConductor: [
      {
        id: 'i1',
        conductor_id: 'c2',
        desde: '2026-12-03T07:00:00-05:00',
        hasta: '2026-12-03T12:00:00-05:00',
        motivo: 'Médico',
      },
    ],
    dias: ['2026-12-03'],
    busEnCelda: (_fecha: string, freqId: string) => (freqId === 'f1' ? 'b1' : ''),
    tripulacionEnCelda: (_fecha: string, freqId: string) =>
      freqId === 'f1'
        ? { conductorId: 'c1', conductorSecundarioId: null }
        : { conductorId: null, conductorSecundarioId: null },
  };

  assert.equal(estadoConductorEnCelda(ctxBase, 'c1', '2026-12-03', 'f2'), 'OCUPADO');
  assert.equal(estadoConductorEnCelda(ctxBase, 'c2', '2026-12-03', 'f1'), 'DESCANSO');

  const pre = preseleccionarTripulacionDeBus(
    {
      ...ctxBase,
      buses: [BUS_1],
      conductoresActivos: new Set(['c1', 'c2']),
    },
    'b1',
    '2026-12-03',
    'f1',
  );
  // c1 está libre para f1 y c2 está en descanso => solo preselecciona c1
  assert.deepEqual(pre, { conductorId: 'c1', conductorSecundarioId: null });
});
