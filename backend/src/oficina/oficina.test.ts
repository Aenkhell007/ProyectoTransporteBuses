import test from "node:test";
import assert from "node:assert/strict";
import {
  sqlComprobantesPendientesOficina,
  sqlResumenOficinaKpis,
} from "./consultas";

test("sqlResumenOficinaKpis agrega sin truncamiento LIMIT 200 y respeta alcance e idioma horario", () => {
  const consulta = sqlResumenOficinaKpis("2026-12-03");
  assert.deepEqual(consulta.valores, ["2026-12-03"]);
  assert.match(consulta.sql, /transporte\.puede\('cooperativa\.leer',r\.cooperativa_id,r\.oficina_id\)/);
  assert.match(consulta.sql, /AT TIME ZONE 'America\/Guayaquil'/);
  assert.match(consulta.sql, /AS ventas_centavos/);
  assert.match(consulta.sql, /AS asientos_vendidos/);
  assert.match(consulta.sql, /AS reservas_confirmadas/);
  assert.match(consulta.sql, /AS comprobantes_pendientes/);
  assert.doesNotMatch(consulta.sql, /LIMIT 200/);
});

test("sqlComprobantesPendientesOficina filtra ultimo intento EN_REVISION y acota limite", () => {
  const defecto = sqlComprobantesPendientesOficina();
  assert.deepEqual(defecto.valores, []);
  assert.match(defecto.sql, /cp\.estado = 'EN_REVISION'/);
  assert.match(defecto.sql, /LIMIT 50/);
  assert.match(defecto.sql, /ORDER BY cp\.created_at DESC/);

  const minimo = sqlComprobantesPendientesOficina(0);
  assert.match(minimo.sql, /LIMIT 1/);

  const maximo = sqlComprobantesPendientesOficina(999);
  assert.match(maximo.sql, /LIMIT 200/);
});
