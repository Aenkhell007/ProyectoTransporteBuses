import { ventasRouter } from "./ventas";
import { reembolsosRouter } from "./reembolsos";
import { leerArchivo } from "../pagos/archivos";
import { cabecerasArchivoPago, ErrorPago } from "../pagos/validacion";
import { conservarDatosCompra } from "../pagos/datos";
import {
  enriquecerCotizacionConVip,
  enriquecerDatosPagoConVip,
  obtenerDetalleVipMarca,
} from "../pagos/desgloseVip";
import type { DatosPago } from "../../../shared/pagos";
import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { consultarLote } from "../lecturas";
import { sesionOficina, ErrorOficina, fechaConsulta } from "./acceso";
import { accesoOficina, sqlTieneAccesoOficina, sqlListarReservas, alcanceReserva } from "./consultas";
import { origenPermitido } from "../origen";

export const oficinaRouter = Router();
oficinaRouter.use(
  "/oficina",
  (req: Request, res: Response, next: NextFunction) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (!["GET", "HEAD"].includes(req.method)) {
      if (
        !origenPermitido(req.get("origin")) ||
        req.get("sec-fetch-site") === "cross-site"
      )
        return next(new ErrorOficina(403, "Origen no autorizado."));
    }
    next();
  },
);
oficinaRouter.get("/oficina/contexto", async (req, res, next) => {
  try {
    res.json(
      await sesionOficina(req, async (db) => ({
        oficinas: await accesoOficina(db),
      })),
    );
  } catch (e) {
    next(e);
  }
});
oficinaRouter.get("/oficina/resumen", async (req, res, next) => {
  try {
    const fecha = fechaConsulta(
      req.query.fecha,
      new Date().toLocaleDateString("en-CA", { timeZone: "America/Guayaquil" }),
    );
    res.json(
      await sesionOficina(req, async (db) => {
        const consultaReservas = sqlListarReservas({ limite: 200 });
        const [acceso, reservas, salidas] = await consultarLote(db, [
          sqlTieneAccesoOficina(),
          consultaReservas,
          {
            sql: `SELECT v.id,b.unidad,v.salida,
        (SELECT count(*)::int FROM transporte.plano_celdas pc WHERE pc.plano_id=v.plano_id AND pc.tipo='ASIENTO') AS capacidad,
        (SELECT count(*)::int FROM transporte.reserva_asientos ra WHERE ra.viaje_id=v.id AND ra.estado='CONFIRMADO') AS vendidos,
        (SELECT ci.nombre FROM transporte.ruta_paradas rp JOIN transporte.terminales t ON t.id=rp.terminal_id JOIN transporte.ciudades ci ON ci.id=t.ciudad_id WHERE rp.ruta_id=f.ruta_id ORDER BY rp.orden LIMIT 1) AS origen,
        (SELECT ci.nombre FROM transporte.ruta_paradas rp JOIN transporte.terminales t ON t.id=rp.terminal_id JOIN transporte.ciudades ci ON ci.id=t.ciudad_id WHERE rp.ruta_id=f.ruta_id ORDER BY rp.orden DESC LIMIT 1) AS destino
        FROM transporte.viajes v JOIN transporte.buses b ON b.id=v.bus_id JOIN transporte.frecuencias f ON f.id=v.frecuencia_id
        WHERE v.estado='PUBLICADO' AND v.salida>now() AND (v.salida AT TIME ZONE 'America/Guayaquil')::date=$1::date
        AND (transporte.puede('cooperativa.leer',v.cooperativa_id) OR EXISTS (SELECT 1 FROM transporte.oficinas o WHERE o.cooperativa_id=v.cooperativa_id AND (transporte.puede('oficina.vender',v.cooperativa_id,o.id) OR transporte.puede('cooperativa.leer',v.cooperativa_id,o.id)))) ORDER BY v.salida LIMIT 20`,
            valores: [fecha],
          },
        ]);
        if (!acceso[0]?.permitido)
          throw new ErrorOficina(403, "No tienes un ámbito de oficina autorizado.");
        const hoy = reservas.filter(
          (r) =>
            r.confirmado_at &&
            new Date(r.confirmado_at).toLocaleDateString("en-CA", {
              timeZone: "America/Guayaquil",
            }) === fecha,
        );
        const pendientes = reservas.filter(
          (r) => r.comprobante_estado === "EN_REVISION",
        );
        return {
          kpis: {
            ventasHoy:
              hoy.reduce((s, r) => s + Number(r.pagado_centavos), 0) / 100,
            asientosVendidos: hoy.reduce((s, r) => s + r.cantidad, 0),
            comprobantesPendientes: pendientes.length,
            reservasConfirmadas: hoy.length,
          },
          comprobantesPendientes: pendientes.map((r) => ({
            id: r.comprobante_id,
            reserva: r.compra_codigo ?? r.id,
            cliente: r.cliente,
            viaje: r.ruta,
            monto: Number(r.reportado_centavos) / 100,
            estado: "En verificación",
          })),
          proximasSalidas: salidas.map((v) => ({
            id: v.id,
            ruta: `${v.origen} → ${v.destino}`,
            hora: new Date(v.salida).toLocaleTimeString("es-EC", {
              timeZone: "America/Guayaquil",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            }),
            unidad: v.unidad,
            asientosVendidos: v.vendidos,
            capacidad: v.capacidad,
          })),
        };
      }),
    );
  } catch (e) {
    next(e);
  }
});

oficinaRouter.get("/oficina/reservas", async (req, res, next) => {
  try {
    res.json(
      await sesionOficina(req, async (db) => {
        const [acceso, reservas] = await consultarLote(db, [
          sqlTieneAccesoOficina(),
          sqlListarReservas(),
        ]);
        if (!acceso[0]?.permitido)
          throw new ErrorOficina(403, "No tienes un ámbito de oficina autorizado.");
        return { reservas };
      }),
    );
  } catch (e) {
    next(e);
  }
});
oficinaRouter.get("/oficina/reservas/:id", async (req, res, next) => {
  try {
    res.json(
      await sesionOficina(req, async (db) => {
        const r = (
          await db.query(
            `SELECT r.id FROM transporte.reservas r WHERE r.id=$1 AND ${alcanceReserva()}`,
            [identificador(req.params.id)],
          )
        ).rows[0];
        if (!r)
          throw new ErrorOficina(404, "Reserva no disponible en tu ámbito.");
        const datos = (
          await db.query("SELECT transporte.compra_resumen($1) AS datos", [
            r.id,
          ])
        ).rows[0].datos;
        if (datos?.cotizacion) {
          const detalle = await obtenerDetalleVipMarca(db, r.id);
          if (detalle) {
            datos.cotizacion = enriquecerCotizacionConVip(
              datos.cotizacion,
              detalle.tarifaNormalCentavos,
            );
          }
        }
        return datos;
      }),
    );
  } catch (e) {
    next(e);
  }
});
export function identificador(v: unknown): string {
  if (
    typeof v !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  )
    throw new ErrorOficina(422, "Identificador no válido.");
  return v;
}

oficinaRouter.get("/oficina/comprobantes", async (req, res, next) => {
  try {
    res.json(
      await sesionOficina(req, async (db) => {
        const [acceso, comprobantes] = await consultarLote(db, [
          sqlTieneAccesoOficina(),
          sqlListarReservas({
            historial: true,
            soloComprobantes: true,
            limite: 200,
          }),
        ]);
        if (!acceso[0]?.permitido)
          throw new ErrorOficina(403, "No tienes un ámbito de oficina autorizado.");
        return { comprobantes };
      }),
    );
  } catch (e) {
    next(e);
  }
});
oficinaRouter.get("/oficina/comprobantes/:id", async (req, res, next) => {
  try {
    res.json(
      await sesionOficina(req, async (db) => {
        const compId = identificador(req.params.id);
        const [acceso, filas] = await consultarLote(db, [
          sqlTieneAccesoOficina(),
          sqlListarReservas({ historial: true, comprobanteId: compId, limite: 1 }),
        ]);
        if (!acceso[0]?.permitido)
          throw new ErrorOficina(403, "No tienes un ámbito de oficina autorizado.");
        const fila = filas[0];
        if (!fila) throw new ErrorOficina(404, "Comprobante no disponible.");
        const d = (
          await db.query(
            "SELECT transporte.consultar_pago_cliente($1) AS datos",
            [fila.id],
          )
        ).rows[0].datos as DatosPago;
        return {
          comprobante: fila,
          compra: await enriquecerDatosPagoConVip(db, conservarDatosCompra(d)),
        };
      }),
    );
  } catch (e) {
    next(e);
  }
});
oficinaRouter.get(
  "/oficina/comprobantes/:id/archivo",
  async (req, res, next) => {
    try {
      const a = await sesionOficina(req, async (db) => {
        const r = (
          await db.query(
            `SELECT a.ruta_privada,a.mime FROM transporte.comprobantes cp JOIN transporte.intentos_pago i ON i.id=cp.intento_id JOIN transporte.reservas r ON r.id=i.reserva_id JOIN transporte.archivos a ON a.id=cp.archivo_id WHERE cp.id=$1 AND ${alcanceReserva("pagos.revisar")}`,
            [identificador(req.params.id)],
          )
        ).rows[0];
        if (!r) throw new ErrorOficina(404, "Archivo no disponible.");
        return r;
      });
      res
        .set(
          cabecerasArchivoPago(
            a.ruta_privada,
            a.mime,
            req.query.descargar !== "1",
          ),
        )
        .send(await leerArchivo(a.ruta_privada));
    } catch (e) {
      next(e);
    }
  },
);
oficinaRouter.use(reembolsosRouter);
oficinaRouter.use(ventasRouter);
oficinaRouter.use(
  (e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const code = (e as { code?: string })?.code;
    const status =
      e instanceof ErrorOficina || e instanceof ErrorPago
        ? e.status
        : code === "28000"
          ? 401
          : code === "42501"
            ? 403
            : ["P0001", "23505", "23P01"].includes(code ?? "")
              ? 409
              : ["22P02", "22007"].includes(code ?? "")
                ? 422
                : 503;
    res.status(status).json({
      error:
        e instanceof ErrorOficina || e instanceof ErrorPago
          ? e.message
          : status === 401
            ? "La sesión venció. Inicia sesión."
            : status === 403
              ? "No tienes permiso para esta operación."
              : status === 409
                ? "El estado cambió. Actualiza la consulta antes de reintentar."
                : "No se pudo completar la operación.",
    });
  },
);
