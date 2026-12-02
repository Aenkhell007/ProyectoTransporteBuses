import test from "node:test";
import assert from "node:assert/strict";
import {
  construirOpcionesDesdeUbicaciones,
  criteriosAUrl,
  criteriosInmediatosDesdeFormulario,
  formularioDesdeUrl,
  validarBusqueda,
} from "../src/features/compra/busqueda.ts";
import type { UbicacionBusqueda } from "../src/types/compra/catalogo.ts";

const CIUDAD_AMBATO = "a1b2c3d4-1111-4111-8111-111111111111";
const CIUDAD_QUITO = "b1b2c3d4-2222-4222-8222-222222222222";
const CIUDAD_LATACUNGA = "c1b2c3d4-3333-4333-8333-333333333333";

const TERM_INGAHURCO = "11111111-1111-4111-8111-111111111111";
const TERM_SUR_AMBATO = "22222222-2222-4222-8222-222222222222";
const TERM_CARCELEN = "33333333-3333-4333-8333-333333333333";
const PARADERO_LATACUNGA = "44444444-4444-4444-8444-444444444444";

test("busqueda interprovincial e intraprovincial permiten explorar sin filtros ni cantidad predefinida", () => {
  const validas = new Set([CIUDAD_AMBATO, CIUDAD_QUITO]);

  const inter = validarBusqueda(
    { modalidad: "INTERPROVINCIAL", origen: "", destino: "", fecha: "", cantidad: "" },
    validas,
    "2026-12-01",
  );
  assert.equal(Object.keys(inter.errores).length, 0);
  assert.ok(inter.criterios);
  assert.equal(inter.criterios.modalidad, undefined);
  assert.equal(inter.criterios.cantidad, null);

  const urlInter = criteriosAUrl(inter.criterios);
  assert.equal(urlInter.get("modalidad"), null);
  assert.equal(urlInter.get("origen"), null);
  assert.equal(urlInter.get("destino"), null);
  assert.equal(urlInter.get("fecha"), null);
  assert.equal(urlInter.get("cantidad"), null);

  const intra = validarBusqueda(
    {
      modalidad: "INTRAPROVINCIAL",
      provincia: "Tungurahua",
      origen: "",
      destino: "",
      fecha: "",
      cantidad: "",
    },
    validas,
    "2026-12-01",
  );
  assert.equal(Object.keys(intra.errores).length, 0);
  assert.ok(intra.criterios);
  assert.equal(intra.criterios.modalidad, "INTRAPROVINCIAL");
  assert.equal(intra.criterios.provincia, "Tungurahua");
  assert.equal(intra.criterios.cantidad, null);

  const urlIntra = criteriosAUrl(intra.criterios);
  assert.equal(urlIntra.get("modalidad"), "intraprovincial");
  assert.equal(urlIntra.get("provincia"), "Tungurahua");
  assert.equal(urlIntra.get("cantidad"), null);

  const form = formularioDesdeUrl(urlIntra);
  assert.equal(form.modalidad, "INTRAPROVINCIAL");
  assert.equal(form.provincia, "Tungurahua");
  assert.equal(form.cantidad, "");

  const inmediato = criteriosInmediatosDesdeFormulario(form, "2026-12-01");
  assert.ok(inmediato);
  assert.equal(inmediato.cantidad, null);
});

test("busqueda interprovincial rechaza mismo origen y destino", () => {
  const validas = new Set([CIUDAD_AMBATO, CIUDAD_QUITO]);
  const res = validarBusqueda(
    {
      modalidad: "INTERPROVINCIAL",
      origen: CIUDAD_AMBATO,
      destino: CIUDAD_AMBATO,
      fecha: "2026-12-10",
      cantidad: "2",
    },
    validas,
    "2026-12-01",
  );
  assert.equal(res.criterios, null);
  assert.ok(res.errores.destino);
});

test("busqueda intraprovincial rechaza mismo paradero pero permite misma ciudad con paraderos distintos", () => {
  const validas = new Set([CIUDAD_AMBATO]);
  const mismoParadero = validarBusqueda(
    {
      modalidad: "INTRAPROVINCIAL",
      origen: CIUDAD_AMBATO,
      origenTerminal: TERM_INGAHURCO,
      destino: CIUDAD_AMBATO,
      destinoTerminal: TERM_INGAHURCO,
      fecha: "",
      cantidad: "2",
    },
    validas,
    "2026-12-01",
  );
  assert.equal(mismoParadero.criterios, null);
  assert.ok(mismoParadero.errores.destino);

  const distintosParaderos = validarBusqueda(
    {
      modalidad: "INTRAPROVINCIAL",
      origen: CIUDAD_AMBATO,
      origenTerminal: TERM_INGAHURCO,
      destino: CIUDAD_AMBATO,
      destinoTerminal: TERM_SUR_AMBATO,
      fecha: "",
      cantidad: "2",
    },
    validas,
    "2026-12-01",
  );
  assert.equal(Object.keys(distintosParaderos.errores).length, 0);
  assert.ok(distintosParaderos.criterios);
  assert.equal(distintosParaderos.criterios.cantidad, 2);
});

test("construirOpcionesDesdeUbicaciones respeta embarque, desembarque, alcance del recorrido y evita opcion Todas redundante", () => {
  const ubicaciones: UbicacionBusqueda[] = [
    {
      terminal_id: TERM_INGAHURCO,
      nombre: "Terminal Terrestre Ingahurco",
      tipo_punto: "TERMINAL",
      ciudad_id: CIUDAD_AMBATO,
      ciudad: "Ambato",
      provincia: "Tungurahua",
      permite_embarque: true,
      permite_desembarque: false,
      destinos_terminal_ids: [PARADERO_LATACUNGA, TERM_CARCELEN],
      origenes_terminal_ids: [],
    },
    {
      terminal_id: TERM_SUR_AMBATO,
      nombre: "Terminal Terrestre Sur Ambato",
      tipo_punto: "TERMINAL",
      ciudad_id: CIUDAD_AMBATO,
      ciudad: "Ambato",
      provincia: "Tungurahua",
      permite_embarque: true,
      permite_desembarque: false,
      destinos_terminal_ids: [TERM_CARCELEN],
      origenes_terminal_ids: [],
    },
    {
      terminal_id: PARADERO_LATACUNGA,
      nombre: "Paradero Terminal Latacunga",
      tipo_punto: "PARADERO",
      ciudad_id: CIUDAD_LATACUNGA,
      ciudad: "Latacunga",
      provincia: "Cotopaxi",
      permite_embarque: true,
      permite_desembarque: true,
      destinos_terminal_ids: [TERM_CARCELEN],
      origenes_terminal_ids: [TERM_INGAHURCO],
    },
    {
      terminal_id: TERM_CARCELEN,
      nombre: "Terminal Terrestre Carcelén",
      tipo_punto: "TERMINAL",
      ciudad_id: CIUDAD_QUITO,
      ciudad: "Quito",
      provincia: "Pichincha",
      permite_embarque: false,
      permite_desembarque: true,
      destinos_terminal_ids: [],
      origenes_terminal_ids: [TERM_INGAHURCO, TERM_SUR_AMBATO, PARADERO_LATACUNGA],
    },
  ];

  // Carcelen solo permite desembarque, no debe salir como ORIGEN; Ambato tiene 2 terminales => aparece opcion "Todas"
  const origenes = construirOpcionesDesdeUbicaciones(ubicaciones, "ORIGEN");
  assert.equal(origenes.some((o) => o.valor.includes(TERM_CARCELEN)), false);
  assert.equal(origenes.some((o) => o.valor === CIUDAD_AMBATO && o.etiqueta.includes("Todas")), true);
  // Latacunga tiene 1 solo punto activo => no aparece opcion "Todas" redundante
  assert.equal(origenes.some((o) => o.valor === CIUDAD_LATACUNGA), false);
  assert.equal(origenes.some((o) => o.valor === `${CIUDAD_LATACUNGA}::${PARADERO_LATACUNGA}`), true);

  // Ingahurco solo permite embarque, no debe salir como DESTINO; al elegir Sur Ambato, Latacunga no es alcanzable
  const destinosDesdeSurAmbato = construirOpcionesDesdeUbicaciones(
    ubicaciones,
    "DESTINO",
    { ciudadId: CIUDAD_AMBATO, terminalId: TERM_SUR_AMBATO },
  );
  assert.deepEqual(
    destinosDesdeSurAmbato.map((o) => o.valor),
    [`${CIUDAD_QUITO}::${TERM_CARCELEN}`],
  );
});
