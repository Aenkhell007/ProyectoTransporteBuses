import test from 'node:test';
import assert from 'node:assert/strict';
import {
  codificarSeleccionUbicacion,
  construirOpcionesUbicacion,
  criteriosAUrl,
  criteriosInmediatosDesdeFormulario,
  decodificarSeleccionUbicacion,
  formularioDesdeUrl,
  validarBusqueda,
} from '../src/features/compra/busqueda.ts';
import type { Ciudad } from '../src/types/compra/catalogo.ts';

const QUITO_ID = 'b2b14c91-5d8b-4d3a-92b5-e296df6230f9';
const AMBATO_ID = 'a1b2c3d4-1111-4111-8111-111111111111';
const QUITUMBE_ID = '20e61c6d-975f-4e6c-a958-9563a21d59ee';
const CARCELEN_ID = 'ff30d62b-d0f0-45a7-84bb-58d886e82de1';

const ciudades: Ciudad[] = [
  {
    id: AMBATO_ID,
    nombre: 'Ambato',
    provincia: 'Tungurahua',
    terminales: ['Terminal Terrestre Ingahurco', 'Terminal Terrestre Sur Ambato'],
    terminales_detalle: [
      { id: '11111111-1111-4111-8111-111111111112', nombre: 'Terminal Terrestre Ingahurco' },
      { id: '11111111-1111-4111-8111-111111111113', nombre: 'Terminal Terrestre Sur Ambato' },
    ],
  },
  {
    id: QUITO_ID,
    nombre: 'Quito',
    provincia: 'Pichincha',
    terminales: ['Terminal Terrestre Carcelén', 'Terminal Terrestre Quitumbe'],
    terminales_detalle: [
      { id: CARCELEN_ID, nombre: 'Terminal Terrestre Carcelén' },
      { id: QUITUMBE_ID, nombre: 'Terminal Terrestre Quitumbe' },
    ],
  },
];

test('construirOpcionesUbicacion expone Quito general, Carcelén y Quitumbe como opciones seleccionables', () => {
  const opciones = construirOpcionesUbicacion(ciudades);
  const quitumbe = opciones.find((o) => /Quitumbe/.test(o.etiqueta));
  const carcelen = opciones.find((o) => /Carcelén/.test(o.etiqueta));
  const quitoGeneral = opciones.find((o) => o.valor === QUITO_ID);

  assert.ok(quitoGeneral);
  assert.equal(quitoGeneral.etiqueta, 'Quito (Pichincha)');
  assert.ok(quitumbe);
  assert.equal(quitumbe.etiqueta, 'Quito — Terminal Terrestre Quitumbe');
  assert.deepEqual(decodificarSeleccionUbicacion(quitumbe.valor), {
    ciudadId: QUITO_ID,
    terminalId: QUITUMBE_ID,
  });
  assert.ok(carcelen);
  assert.equal(
    codificarSeleccionUbicacion(QUITO_ID, CARCELEN_ID),
    carcelen.valor,
  );
});

test('validarBusqueda y criteriosAUrl preservan origen_terminal y destino_terminal sin cascada', () => {
  const validas = new Set([AMBATO_ID, QUITO_ID]);
  const res = validarBusqueda(
    {
      origen: AMBATO_ID,
      destino: QUITO_ID,
      destinoTerminal: QUITUMBE_ID,
      fecha: '2026-12-03',
      cantidad: '2',
    },
    validas,
    '2026-12-01',
  );
  assert.equal(Object.keys(res.errores).length, 0);
  assert.ok(res.criterios);
  assert.equal(res.criterios.destinoTerminal, QUITUMBE_ID);

  const url = criteriosAUrl(res.criterios);
  assert.equal(url.get('destino_terminal'), QUITUMBE_ID);

  const leido = formularioDesdeUrl(url);
  assert.equal(leido.destinoTerminal, QUITUMBE_ID);

  const inmediato = criteriosInmediatosDesdeFormulario(leido, '2026-12-01');
  assert.ok(inmediato);
  assert.equal(inmediato.destinoTerminal, QUITUMBE_ID);
});
