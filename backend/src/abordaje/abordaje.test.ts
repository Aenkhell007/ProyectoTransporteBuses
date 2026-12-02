import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { ErrorAbordaje, crearAbordajeRouter, errorViaje, estadoError, extraerQr, uuidAbordaje } from "./router";

const QR = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

test("extraerQr acepta el UUID puro o dentro del texto leído", () => {
  assert.equal(extraerQr(QR), QR);
  assert.equal(extraerQr(` ${QR.toUpperCase()} `), QR);
  assert.equal(extraerQr(`https://gran-continental.test/boleto/${QR}`), QR);
});

test("extraerQr rechaza contenido que no es un boleto", () => {
  assert.throws(() => extraerQr("hola"), ErrorAbordaje);
  assert.throws(() => extraerQr(123), ErrorAbordaje);
  assert.throws(() => extraerQr("x".repeat(600)), ErrorAbordaje);
});

test("uuidAbordaje exige un UUID exacto", () => {
  assert.equal(uuidAbordaje(QR, "clave"), QR);
  assert.throws(() => uuidAbordaje(`${QR}x`, "clave"), (e: unknown) => e instanceof ErrorAbordaje && e.status === 422);
});

test("estadoError traduce los códigos de PostgreSQL sin filtrar detalles", () => {
  assert.equal(estadoError({ code: "P0002" }).status, 404);
  assert.equal(estadoError({ code: "42501" }).status, 403);
  assert.equal(estadoError({ code: "23505" }).status, 409);
  assert.equal(estadoError({ code: "23505" }).mensaje, "Este pasajero ya registró su abordaje.");
  assert.equal(estadoError({ code: "P0001" }).status, 409);
  assert.equal(estadoError({ code: "28000" }).status, 401);
  assert.equal(estadoError(new Error("secreto interno")).status, 503);
  assert.ok(!estadoError(new Error("secreto interno")).mensaje.includes("secreto"));
});

const VIAJE = "11111111-2222-3333-4444-555555555555";

type Consulta = { sql: string; valores: unknown[] };

/** Servidor con un cliente SQL falso: prueba el contrato HTTP, no las reglas de la base. */
async function conServidor<T>(responder: (c: Consulta) => unknown, prueba: (url: string, consultas: Consulta[]) => Promise<T>) {
  const consultas: Consulta[] = [];
  const contexto = async (_req: unknown, trabajo: (db: never) => Promise<unknown>) =>
    trabajo({
      query: async (sql: string, valores: unknown[] = []) => {
        const consulta = { sql, valores };
        consultas.push(consulta);
        const resultado = responder(consulta);
        if (resultado instanceof Error) throw resultado;
        return { rows: [{ datos: resultado }] };
      },
    } as never);
  const app = express();
  app.use("/abordaje", crearAbordajeRouter(contexto as never));
  const servidor = app.listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  try {
    return await prueba(`http://127.0.0.1:${(servidor.address() as AddressInfo).port}/abordaje`, consultas);
  } finally {
    servidor.close();
  }
}

const errorSql = (code: string) => Object.assign(new Error("detalle interno"), { code });

test("iniciar un viaje publicado llama iniciar_viaje y devuelve EN_RUTA", async () => {
  await conServidor(
    () => ({ id: VIAJE, estado: "EN_RUTA" }),
    async (url, consultas) => {
      const res = await fetch(`${url}/viajes/${VIAJE}/iniciar`, { method: "POST" });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { viaje: { estado: string } }).viaje.estado, "EN_RUTA");
      assert.match(consultas[0].sql, /iniciar_viaje/);
      assert.deepEqual(consultas[0].valores, [VIAJE]);
    },
  );
});

test("terminar un viaje iniciado llama finalizar_viaje y devuelve FINALIZADO", async () => {
  await conServidor(
    () => ({ id: VIAJE, estado: "FINALIZADO" }),
    async (url, consultas) => {
      const res = await fetch(`${url}/viajes/${VIAJE}/finalizar`, { method: "POST" });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { viaje: { estado: string } }).viaje.estado, "FINALIZADO");
      assert.match(consultas[0].sql, /finalizar_viaje/);
    },
  );
});

test("iniciar un viaje de otra cooperativa o de otro conductor responde 403 sin filtrar detalles", async () => {
  await conServidor(
    () => errorSql("42501"),
    async (url) => {
      const res = await fetch(`${url}/viajes/${VIAJE}/iniciar`, { method: "POST" });
      assert.equal(res.status, 403);
      assert.ok(!JSON.stringify(await res.json()).includes("detalle interno"));
    },
  );
});

test("terminar un viaje que no está iniciado responde 409", async () => {
  await conServidor(
    () => errorSql("P0001"),
    async (url) => {
      const res = await fetch(`${url}/viajes/${VIAJE}/finalizar`, { method: "POST" });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error: string }).error, "El viaje no está en un estado válido para esta acción.");
    },
  );
});

test("un viaje inexistente responde 404 y un id mal formado 422 sin consultar la base", async () => {
  await conServidor(
    () => errorSql("P0002"),
    async (url, consultas) => {
      assert.equal((await fetch(`${url}/viajes/${VIAJE}/iniciar`, { method: "POST" })).status, 404);
      const antes = consultas.length;
      assert.equal((await fetch(`${url}/viajes/no-es-uuid/iniciar`, { method: "POST" })).status, 422);
      assert.equal(consultas.length, antes);
    },
  );
});

test("GET /viajes lista los viajes que devuelve viajes_abordaje", async () => {
  await conServidor(
    () => [{ id: VIAJE, estado: "PUBLICADO" }],
    async (url, consultas) => {
      const res = await fetch(`${url}/viajes`);
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { viajes: unknown[] }).viajes.length, 1);
      assert.match(consultas[0].sql, /viajes_abordaje/);
    },
  );
});

test("errorViaje deja pasar los errores desconocidos", () => {
  const raro = errorSql("XX000");
  assert.equal(errorViaje(raro), raro);
  assert.equal(estadoError(errorViaje(raro)).status, 503);
});
