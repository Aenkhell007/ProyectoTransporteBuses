import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
import { Pool } from "pg";

test(
  "pagos reales: cotización, permisos, rechazo, reenvío, aprobación y documento; todo se revierte",
  { skip: process.env.PROBAR_PAGOS_DB !== "1" },
  async () => {
    config({ path: resolve(__dirname, "../../.env"), quiet: true });
    const carpeta = resolve(__dirname, "../../conexion-bd");
    config({ path: resolve(carpeta, ".env"), quiet: true });
    assert.ok(
      process.env.DIRECT_URL,
      "Falta DIRECT_URL para la prueba explícita",
    );
    const url = new URL(process.env.DIRECT_URL);
    for (const k of [
      "sslmode",
      "sslcert",
      "sslrootcert",
      "sslkey",
      "sslidentity",
      "sslaccept",
      "schema",
    ])
      url.searchParams.delete(k);
    const ca = process.env.DB_SSL_CA_FILE;
    const pool = new Pool({
      connectionString: url.toString(),
      ssl: {
        rejectUnauthorized: true,
        ...(ca ? { ca: readFileSync(resolve(carpeta, ca), "utf8") } : {}),
      },
      connectionTimeoutMillis: 10000,
    });
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      // Preflight del SQL nuevo dentro de la misma transacción: no despliega ni deja fixtures.
      const migracion = readFileSync(
        resolve(
          carpeta,
          "prisma/migrations/20261104_consulta_pago_cliente/migration.sql",
        ),
        "utf8",
      );
      await db.query(
        migracion
          .replace(/CREATE FUNCTION/g, "CREATE OR REPLACE FUNCTION")
          .replace(/^BEGIN;\s*/, "")
          .replace(/COMMIT;\s*$/, ""),
      );
      const compraSql=readFileSync(resolve(carpeta,"prisma/migrations/20261105_compra_cliente/migration.sql"),"utf8");
      await db.query(compraSql.replace(/CREATE FUNCTION/g,"CREATE OR REPLACE FUNCTION").replace(/ADD COLUMN /g,"ADD COLUMN IF NOT EXISTS ").replace(/^BEGIN;\s*/, "").replace(/COMMIT;\s*$/, ""));
      const edicionSql=readFileSync(resolve(carpeta,"prisma/migrations/20261106_edicion_asientos_pasajeros/migration.sql"),"utf8");
      await db.query(edicionSql.replace(/CREATE FUNCTION/g,"CREATE OR REPLACE FUNCTION").replace(/ADD COLUMN /g,"ADD COLUMN IF NOT EXISTS ").replace(/^BEGIN;\s*/, "").replace(/COMMIT;\s*$/, ""));
      if (!(await db.query("SELECT to_regclass('transporte.ventas_oficina_peticiones') AS tabla")).rows[0].tabla) {
        await db.query(readFileSync(resolve(carpeta,'prisma/migrations/20261112_venta_oficina_idempotente/migration.sql'),'utf8').replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, ''));
      }
      await db.query("GRANT transporte_runtime TO CURRENT_USER"); // Solo en esta transacción; ROLLBACK restaura la membresía.
      if (!(await db.query("SELECT to_regclass('transporte.pagos_qr_contenidos') AS tabla")).rows[0].tabla) {
        await db.query(readFileSync(resolve(carpeta,'prisma/migrations/20261114_configuracion_pagos/migration.sql'),'utf8').replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, ''));
      }
      const marca = randomUUID();
      const insertar = async (
        tabla: string,
        columnas: string,
        valores: unknown[],
      ) => {
        const r = await db.query(
          `INSERT INTO transporte.${tabla}(${columnas}) VALUES(${valores.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
          valores,
        );
        return r.rows[0].id as string;
      };
      async function usuario(rol?: string) {
        const id = await insertar(
          "usuarios",
          "nombres,apellidos,tipo_documento,documento,email,email_verificado_at",
          [
            "Prueba",
            "Pagos",
            "OTRO",
            randomUUID().slice(0, 30),
            `${randomUUID()}@example.com`,
            new Date(),
          ],
        );
        const token = randomBytes(32).toString("base64url"),
          hash = createHash("sha256").update(token).digest("hex");
        await db.query(
          "INSERT INTO transporte.sesiones(usuario_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",
          [id, hash],
        );
        if (rol)
          await db.query(
            "INSERT INTO transporte.usuario_roles_globales(usuario_id,rol_id) SELECT $1,id FROM transporte.roles WHERE codigo=$2",
            [id, rol],
          );
        return { id, hash, token };
      }
      const admin = await usuario("ADMIN_SISTEMA"),
        cliente = await usuario(),
        otro = await usuario();
      await db.query("SELECT transporte.abrir_contexto($1)", [admin.hash]);
      const coop = await insertar("cooperativas", "nombre,razon_social,ruc", [
        "PRUEBA ROLLBACK",
        "Prueba técnica",
        marca.slice(0, 20),
      ]);
      const ciudad1 = await insertar("ciudades", "nombre,provincia", [
          marca.slice(0, 20),
          "Prueba",
        ]),
        ciudad2 = await insertar("ciudades", "nombre,provincia", [
          marca.slice(0, 20) + "D",
          "Prueba",
        ]);
      const t1 = await insertar("terminales", "ciudad_id,nombre", [
          ciudad1,
          "Origen",
        ]),
        t2 = await insertar("terminales", "ciudad_id,nombre", [
          ciudad2,
          "Destino",
        ]);
      const ruta = await insertar("rutas", "cooperativa_id,nombre", [
        coop,
        "Ruta prueba",
      ]);
      for (const [terminal, orden, minutos] of [
        [t1, 1, 0],
        [t2, 2, 60],
      ])
        await insertar(
          "ruta_paradas",
          "cooperativa_id,ruta_id,terminal_id,orden,minutos_desde_origen",
          [coop, ruta, terminal, orden, minutos],
        );
      const grupo = await insertar("grupos_bus", "cooperativa_id,nombre", [
        coop,
        "Confort",
      ]);
      const frecuencia = await insertar(
        "frecuencias",
        "cooperativa_id,ruta_id,codigo,hora_salida,resolucion_ant,tipo_viaje",
        [coop, ruta, "PRUEBA", "06:00", "PRUEBA", "DIRECTO"],
      );
      await insertar(
        "frecuencia_grupo",
        "cooperativa_id,frecuencia_id,grupo_id",
        [coop, frecuencia, grupo],
      );
      const bus = await insertar(
        "buses",
        "cooperativa_id,grupo_id,unidad,placa,chasis,carroceria",
        [coop, grupo, "PRUEBA", marca.slice(0, 20), "Prueba", "Prueba"],
      );
      const plano = await insertar(
        "planos",
        "cooperativa_id,bus_id,numero_version,nombre,pisos",
        [coop, bus, 1, "Prueba", 1],
      );
      const clase = (
        await db.query(
          "SELECT id FROM transporte.clases_asiento WHERE codigo='NORMAL'",
        )
      ).rows[0].id;
      const asiento = await insertar(
        "plano_celdas",
        "cooperativa_id,plano_id,piso,fila,columna,tipo,codigo,clase_id",
        [coop, plano, 1, 1, 1, "ASIENTO", "1A", clase],
      );
      const asiento2 = await insertar(
        "plano_celdas",
        "cooperativa_id,plano_id,piso,fila,columna,tipo,codigo,clase_id",
        [coop, plano, 1, 1, 2, "ASIENTO", "1B", clase],
      );
      const asiento4 = await insertar("plano_celdas","cooperativa_id,plano_id,piso,fila,columna,tipo,codigo,clase_id",[coop,plano,1,1,4,"ASIENTO","1D",clase]);
      const asiento3 = await insertar("plano_celdas","cooperativa_id,plano_id,piso,fila,columna,tipo,codigo,clase_id",[coop,plano,1,1,3,"ASIENTO","1C",clase]);
      const adicionales: string[]=[];
      for (let columna=1;columna<=4;columna++) adicionales.push(await insertar("plano_celdas","cooperativa_id,plano_id,piso,fila,columna,tipo,codigo,clase_id",[coop,plano,1,2,columna,"ASIENTO",`2${columna}`,clase]));
      await db.query(
        "UPDATE transporte.planos SET publicado=true WHERE id=$1",
        [plano],
      );
      const impuesto = (
        await db.query(
          "SELECT id FROM transporte.impuestos WHERE codigo='IVA0_TRANSPORTE'",
        )
      ).rows[0].id;
      await insertar(
        "tarifas",
        "cooperativa_id,frecuencia_id,grupo_id,clase_id,origen_orden,destino_orden,precio_centavos,impuesto_id,vigencia",
        [coop, frecuencia, grupo, clase, 1, 2, 2345, impuesto, "[2020-01-01,)"],
      );
      const viaje = await insertar(
        "viajes",
        "cooperativa_id,frecuencia_id,bus_id,plano_id,salida,llegada,liberacion_bus,estado",
        [
          coop,
          frecuencia,
          bus,
          plano,
          new Date(Date.now() + 86400000),
          new Date(Date.now() + 90000000),
          new Date(Date.now() + 93600000),
          "PUBLICADO",
        ],
      );
      const banco = (
        await db.query(
          "SELECT id FROM transporte.bancos WHERE codigo='PICHINCHA'",
        )
      ).rows[0].id;
      const cuenta = await insertar(
        "cuentas_bancarias",
        "cooperativa_id,banco_id,tipo,numero,titular,documento_titular,activa",
        [coop, banco, "CORRIENTE", "SOLO-PRUEBA", "Prueba", "PRUEBA", true],
      );
      await db.query(
        "INSERT INTO transporte.cooperativa_metodos_pago(cooperativa_id,metodo_id,habilitado) SELECT $1,id,true FROM transporte.metodos_pago WHERE codigo='BANCO'",
        [coop],
      );
      await insertar(
        "politica_comprobantes",
        "cooperativa_id,referencia_obligatoria",
        [coop, true],
      );
      async function sesion(hash: string) {
        await db.query("RESET ROLE");
        await db.query("SET LOCAL ROLE transporte_runtime");
        await db.query("SELECT transporte.abrir_contexto($1)", [hash]);
      }
      async function rechaza(sql: string, params: unknown[], code: string) {
        await db.query("SAVEPOINT invalido");
        try {
          await assert.rejects(db.query(sql, params), { code });
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT invalido");
        }
      }
      await sesion(cliente.hash);
      const reserva = (
        await db.query(
          "SELECT transporte.reservar_asientos($1,1,2,$2::uuid[]) AS id",
          [viaje, [asiento]],
        )
      ).rows[0].id;
      const ra = (
        await db.query(
          "SELECT id FROM transporte.reserva_asientos WHERE reserva_id=$1",
          [reserva],
        )
      ).rows[0].id;
      await db.query("SELECT transporte.guardar_pasajero($1,$2::jsonb)", [
        ra,
        JSON.stringify({
          nombres: "Prueba",
          apellidos: "Pasajero",
          tipoDocumento: "OTRO",
          documento: "PRUEBA",
          nacimiento: "1990-01-01",
        }),
      ]);
      await db.query("SELECT transporte.cotizar($1)", [reserva]);
      await db.query("SELECT transporte.aceptar_cotizacion($1,1)", [reserva]);
      await sesion(admin.hash);
      await db.query('UPDATE transporte.cuentas_bancarias SET predeterminada=true WHERE id=$1', [cuenta]);
      const qrContenido = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64');
      const qrId = await insertar('archivos','propietario_id,cooperativa_id,categoria,ruta_privada,mime,bytes,sha256,validado_servidor', [admin.id,coop,'QR_BANCARIO',`qr-test/${randomUUID()}`,'image/png',qrContenido.length,createHash('sha256').update(qrContenido).digest('hex'),true]);
      await db.query('INSERT INTO transporte.pagos_qr_contenidos(archivo_id,cooperativa_id,contenido) VALUES($1,$2,$3)', [qrId,coop,qrContenido]);
      await db.query('UPDATE transporte.cuentas_bancarias SET qr_archivo_id=$2 WHERE id=$1', [cuenta,qrId]);
      await sesion(cliente.hash);
      assert.equal((await db.query('SELECT transporte.cuenta_predeterminada_cliente($1) AS id',[reserva])).rows[0].id,cuenta);
      assert.deepEqual((await db.query('SELECT transporte.qr_cuenta_cliente($1,$2) AS qr',[reserva,cuenta])).rows[0].qr,qrContenido);
      const consultar = async () =>
        (
          await db.query(
            "SELECT transporte.consultar_pago_cliente($1) AS datos",
            [reserva],
          )
        ).rows[0].datos;
      assert.equal((await consultar()).reserva.total_centavos, 2345);
      assert.equal((await consultar()).cuentas[0].numero, "SOLO-PRUEBA");
      await sesion(otro.hash);
      await rechaza('SELECT transporte.qr_cuenta_cliente($1,$2)', [reserva,cuenta], '42501');
      await rechaza(
        "SELECT transporte.consultar_pago_cliente($1)",
        [reserva],
        "42501",
      );
      await sesion(cliente.hash);
      const clave = randomUUID();
      const intento = (
        await db.query(
          "SELECT transporte.crear_intento_pago($1,'BANCO',$2,$3) AS id",
          [reserva, cuenta, clave],
        )
      ).rows[0].id;
      assert.equal(
        (
          await db.query(
            "SELECT transporte.crear_intento_pago($1,'BANCO',$2,$3) AS id",
            [reserva, cuenta, clave],
          )
        ).rows[0].id,
        intento,
      );
      await sesion(admin.hash);
      await db.query("UPDATE transporte.cuentas_bancarias SET activa=false,predeterminada=false,qr_archivo_id=null,numero='MODIFICADO-PRUEBA' WHERE id=$1",[cuenta]);
      await sesion(cliente.hash);
      assert.equal((await consultar()).intento.cuentaSnapshot.numero,'SOLO-PRUEBA');
      assert.deepEqual((await db.query('SELECT transporte.qr_cuenta_cliente($1,$2) AS qr',[reserva,cuenta])).rows[0].qr,qrContenido);
      await sesion(admin.hash);
      await db.query("UPDATE transporte.cuentas_bancarias SET activa=true,predeterminada=true,qr_archivo_id=$2,numero='SOLO-PRUEBA' WHERE id=$1",[cuenta,qrId]);
      await sesion(cliente.hash);
      async function archivo(categoria: string, mime: string) {
        return insertar(
          "archivos",
          "propietario_id,cooperativa_id,categoria,ruta_privada,mime,bytes,sha256,validado_servidor",
          [
            categoria === "DOCUMENTO" ? admin.id : cliente.id,
            coop,
            categoria,
            `prueba/${randomUUID()}`,
            mime,
            100,
            randomBytes(32).toString("hex"),
            true,
          ],
        );
      }
      const aid = await archivo("COMPROBANTE", "image/png");
      await rechaza(
        "SELECT transporte.registrar_comprobante($1,$2,'')",
        [intento, aid],
        "P0001",
      );
      const comprobante = (
        await db.query(
          "SELECT transporte.registrar_comprobante($1,$2,'PRUEBA') AS id",
          [intento, aid],
        )
      ).rows[0].id;
      assert.equal((await consultar()).intento.estado, "EN_REVISION");
      assert.equal((await consultar()).documento, null);
      await rechaza(
        "SELECT transporte.decidir_comprobante($1,true,'',1)",
        [comprobante],
        "42501",
      );
      await sesion(admin.hash);
      await db.query(
        "SELECT transporte.decidir_comprobante($1,false,'No legible',1)",
        [comprobante],
      );
      await sesion(cliente.hash);
      assert.equal((await consultar()).comprobante.motivo, "No legible");
      const iid2 = (
        await db.query(
          "SELECT transporte.crear_intento_pago($1,'BANCO',$2,$3) AS id",
          [reserva, cuenta, randomUUID()],
        )
      ).rows[0].id;
      const a2 = await archivo("COMPROBANTE", "application/pdf");
      const c2 = (
        await db.query(
          "SELECT transporte.registrar_comprobante($1,$2,'REENVIO') AS id",
          [iid2, a2],
        )
      ).rows[0].id;
      await sesion(admin.hash);
      await rechaza(
        "SELECT transporte.decidir_comprobante($1,true,'',2)",
        [c2],
        "P0001",
      );
      const compra = (
        await db.query(
          "SELECT transporte.decidir_comprobante($1,true,'',1) AS id",
          [c2],
        )
      ).rows[0].id;
      assert.equal((await consultar()).documento.estado, "PENDIENTE_EMISION");
      const pdf = await archivo("DOCUMENTO", "application/pdf");
      await db.query("SELECT transporte.marcar_boleto_emitido($1,$2)", [
        compra,
        pdf,
      ]);
      const backendPrueba=randomUUID();
      await db.query('SELECT transporte.asignar_entrega_boleto($1,$2)',[compra,backendPrueba]);
      assert.equal((await db.query("SELECT * FROM transporte.reclamar_entrega_boleto('EMAIL',now()-interval '1 hour',$1)",[randomUUID()])).rowCount,0,'Otro backend no toma PDFs privados');
      const entrega=(await db.query("SELECT * FROM transporte.reclamar_entrega_boleto('EMAIL',now()-interval '1 hour',$1)",[backendPrueba])).rows[0];
      assert.equal(entrega.compra_id,compra);assert.ok(entrega.email);assert.equal(entrega.canal,'EMAIL');
      assert.equal((await db.query("SELECT * FROM transporte.reclamar_entrega_boleto('EMAIL',now()-interval '1 hour',$1)",[backendPrueba])).rowCount,0,'No se toma dos veces una entrega en proceso');
      await db.query('SELECT transporte.finalizar_entrega_boleto($1,true,$2,NULL)',[entrega.notificacion_id,'proveedor-simulado']);
      assert.equal((await db.query('SELECT estado FROM transporte.notificaciones WHERE id=$1',[entrega.notificacion_id])).rows[0].estado,'ENVIADA');
      await sesion(cliente.hash);
      assert.equal((await consultar()).documento.estado, "LISTO");
      assert.equal((await consultar()).compra.totalPagadoCentavos, 2345);
      assert.equal(
        (
          await db.query(
            "SELECT (transporte.archivo_pago_autorizado($1,$2)).id AS id",
            [reserva, pdf],
          )
        ).rows[0].id,
        pdf,
      );
      await sesion(otro.hash);
      await rechaza(
        "SELECT transporte.archivo_pago_autorizado($1,$2)",
        [reserva, pdf],
        "42501",
      );

      // Segunda reserva: HTTP real -> middleware -> SQL con RLS -> archivos privados -> PDF.
      await sesion(cliente.hash);
      const rid = (
        await db.query(
          "SELECT transporte.reservar_asientos($1,1,2,$2::uuid[]) AS id",
          [viaje, [asiento2]],
        )
      ).rows[0].id;
      const ra2 = (
        await db.query(
          "SELECT id FROM transporte.reserva_asientos WHERE reserva_id=$1",
          [rid],
        )
      ).rows[0].id;
      await db.query("SELECT transporte.guardar_pasajero($1,$2::jsonb)", [
        ra2,
        JSON.stringify({
          nombres: "Prueba HTTP",
          apellidos: "Pasajero",
          tipoDocumento: "OTRO",
          documento: "PRUEBA-HTTP",
          nacimiento: "1990-01-01",
        }),
      ]);
      await db.query("SELECT transporte.cotizar($1)", [rid]);
      await db.query("SELECT transporte.aceptar_cotizacion($1,1)", [rid]);
      const { mkdtemp, rm } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const temporal = await mkdtemp(resolve(tmpdir(), "pagos-http-"));
      process.env.PAGOS_ARCHIVOS_DIR = temporal;
      const express = (await import("express")).default,
        cookieParser = (await import("cookie-parser")).default;
      const { pool: apiPool } = await import("../database.js");
      const original = apiPool.connect;
      let perderRespuestaCommit = false,
        savepointActivo = false;
      // Mantiene la transacción externa de fixtures: cada request usa su savepoint y sesión auténtica.
      apiPool.connect = (async () => ({
        query: async (sql: string, params?: unknown[]) => {
          if (sql === "BEGIN") {
            savepointActivo = true;
            return db.query("SAVEPOINT peticion_http");
          }
          if (sql === "COMMIT") {
            const resultado = await db.query("RELEASE SAVEPOINT peticion_http");
            savepointActivo = false;
            if (perderRespuestaCommit) {
              perderRespuestaCommit = false;
              throw new Error("Respuesta de COMMIT perdida: solo prueba");
            }
            return resultado;
          }
          if (sql === "ROLLBACK")
            return savepointActivo
              ? db.query("ROLLBACK TO SAVEPOINT peticion_http")
              : { rows: [] };
          return db.query(sql, params);
        },
        release: () => {},
      })) as typeof apiPool.connect;
      const queryOriginal=apiPool.query;
      apiPool.query=((sql: string, params?: unknown[])=>db.query(sql,params)) as typeof apiPool.query;
      const { compraRouter } = await import("../compra/router.js");
      const { pagosRouter } = await import("./router.js");
      const {oficinaRouter}=await import('../oficina/router.js');
      const {adminResumenRouter}=await import('../oficina/admin.js');
      const { abordajeRouter } = await import("../abordaje/router.js");
      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      app.use("/api", oficinaRouter);
      app.use("/api", adminResumenRouter);
      app.use("/api", compraRouter);
      app.use("/api", pagosRouter);
      app.use("/api/abordaje", abordajeRouter);
      const servidor = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => servidor.once("listening", r));
      const direccion = servidor.address();
      assert.ok(direccion && typeof direccion !== "string");
      const base = `http://127.0.0.1:${direccion.port}/api`;
      async function peticion(path: string, token: string, body?: unknown, method?: string) {
        return fetch(base + path, {
          method: method ?? (body === undefined ? "GET" : "POST"),
          headers: {
            cookie: `transporte_sesion=${token}`,
            origin: process.env.FRONTEND_URL ?? "http://127.0.0.1:5173",
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      }
      try {
        // Operaciones de oficina reales con ámbitos distintos y fixtures reversibles.
        await db.query('RESET ROLE');
        const oficina=await insertar('oficinas','cooperativa_id,nombre,direccion',[coop,'Oficina prueba','Solo prueba']);
        const oficinaAjena=await insertar('oficinas','cooperativa_id,nombre,direccion',[coop,'Otra oficina','Solo prueba']);
        const oficinista=await usuario(),ajeno=await usuario();
        for(const [u,o] of [[oficinista.id,oficina],[ajeno.id,oficinaAjena]])await db.query("INSERT INTO transporte.membresias(cooperativa_id,usuario_id,rol_id,oficina_id) SELECT $1,$2,id,$3 FROM transporte.roles WHERE codigo='OFICINISTA'",[coop,u,o]);
        await db.query("INSERT INTO transporte.cooperativa_metodos_pago(cooperativa_id,metodo_id,habilitado) SELECT $1,id,true FROM transporte.metodos_pago WHERE codigo='EFECTIVO' ON CONFLICT(cooperativa_id,metodo_id) DO UPDATE SET habilitado=true",[coop]);
        assert.equal((await peticion('/admin/resumen',cliente.token)).status,403);
        const adminRespuesta=await peticion('/admin/resumen',admin.token);assert.equal(adminRespuesta.status,200);assert.equal(typeof (await adminRespuesta.json()).kpis.oficinas,'number');
        const diaOficina=(await db.query("SELECT (salida AT TIME ZONE 'America/Guayaquil')::date::text fecha FROM transporte.viajes WHERE id=$1",[viaje])).rows[0].fecha;
        const resumenOficina=await peticion('/oficina/resumen?fecha='+diaOficina,oficinista.token);assert.equal(resumenOficina.status,200,await resumenOficina.clone().text());assert.ok((await resumenOficina.json()).proximasSalidas.some((v:{id:string})=>v.id===viaje));
        assert.equal((await peticion('/oficina/contexto',cliente.token)).status,403);
        assert.equal((await peticion('/oficina/contexto',oficinista.token)).status,200);
        const ventaBody={oficina_id:oficina,viaje_id:viaje,origen_orden:1,destino_orden:2,asiento_ids:[adicionales[0]],clave:randomUUID()};
        assert.equal((await peticion('/oficina/ventas/reservas',ajeno.token,ventaBody)).status,403);
        const ventaResp=await peticion('/oficina/ventas/reservas',oficinista.token,ventaBody);
        assert.equal(ventaResp.status,201,await ventaResp.clone().text());const venta=await ventaResp.json();
        const repetida=await peticion('/oficina/ventas/reservas',oficinista.token,ventaBody);
        assert.equal(repetida.status,201);assert.equal((await repetida.json()).reserva_id,venta.reserva_id);
        assert.equal((await peticion('/oficina/ventas/reservas',oficinista.token,{...ventaBody,asiento_ids:[adicionales[1]]})).status,409);
        assert.equal((await peticion('/oficina/reservas/'+venta.reserva_id,ajeno.token)).status,404);
        assert.equal((await peticion('/oficina/reservas/'+venta.reserva_id,cliente.token)).status,404);
        const pasajeroVenta={contacto:{email:'venta@example.com',telefono:'+593990000000'},pasajeros:[{reserva_asiento_id:venta.asientos[0].reserva_asiento_id,nombres:'Comprador',apellidos:'Presencial',tipo_documento:'OTRO',documento:'OFICINA-PRUEBA',nacimiento:'1990-01-01',beneficio_codigo:null,respaldo_archivo_id:null,email:'venta@example.com',telefono:'+593990000000'}]};
        const pasajerosVenta=await peticion('/reservas/'+venta.reserva_id+'/pasajeros',oficinista.token,pasajeroVenta,'PUT');
        assert.equal(pasajerosVenta.status,200,await pasajerosVenta.clone().text());
        const precioResp=await peticion('/reservas/'+venta.reserva_id+'/cotizacion',oficinista.token,{});assert.equal(precioResp.status,201);const precio=await precioResp.json();
        assert.equal((await peticion('/reservas/'+venta.reserva_id+'/aceptar-cotizacion',oficinista.token,{version:precio.version})).status,204);
        const cobro={recibidoCentavos:2500,clave:randomUUID()};
        assert.equal((await peticion('/oficina/ventas/'+venta.reserva_id+'/cobro',ajeno.token,cobro)).status,404);
        const cobrada=await peticion('/oficina/ventas/'+venta.reserva_id+'/cobro',oficinista.token,cobro);assert.equal(cobrada.status,200,await cobrada.clone().text());
        const compraVenta=await cobrada.json();
        const retryCobro=await peticion('/oficina/ventas/'+venta.reserva_id+'/cobro',oficinista.token,cobro);assert.equal(retryCobro.status,200);assert.equal((await retryCobro.json()).compra_id,compraVenta.compra_id);
        assert.equal((await peticion('/oficina/ventas/'+venta.reserva_id+'/cobro',oficinista.token,{...cobro,recibidoCentavos:2600})).status,409);
        const pagoVenta=await (await peticion('/reservas/'+venta.reserva_id+'/pago',oficinista.token)).json();assert.equal(pagoVenta.documento.estado,'LISTO');
        assert.equal((await peticion('/reservas/'+venta.reserva_id+'/archivos/'+pagoVenta.documento.archivoId,oficinista.token)).status,200);
        assert.equal((await peticion('/oficina/reservas',oficinista.token)).status,200);
        assert.equal((await peticion('/oficina/comprobantes',oficinista.token)).status,200);
        assert.equal((await peticion('/oficina/reembolsos',oficinista.token)).status,200);
        const listaVenta=await (await peticion('/oficina/reservas',oficinista.token)).json();
        assert.equal(listaVenta.reservas.find((r:{id:string})=>r.id===venta.reserva_id).cliente,'Comprador Presencial');
        // Política de prueba y devolución completa; todo permanece en la transacción reversible.
        await db.query('RESET ROLE');
        const politica=await insertar('politicas_reembolso','cooperativa_id,numero_version,condiciones,plazo_abono_dias',[coop,991,'Política temporal de prueba',5]);
        await insertar('reglas_reembolso','cooperativa_id,politica_id,minutos_desde,porcentaje_bp',[coop,politica,0,5000]);
        await db.query("UPDATE transporte.politicas_reembolso SET estado='PUBLICADA',publicada_at=now() WHERE id=$1",[politica]);
        await db.query('UPDATE transporte.compras SET politica_reembolso_id=$1 WHERE id=$2',[politica,compraVenta.compra_id]);
        const elegible=await peticion('/oficina/reembolsos/elegibilidad/'+compraVenta.compra_id,oficinista.token);assert.equal(elegible.status,200);assert.equal((await elegible.json()).elegible,true);
        const solicitudBody={compraId:compraVenta.compra_id,motivo:'Solicitud de devolución de prueba',clave:randomUUID()};
        assert.equal((await peticion('/oficina/reembolsos',ajeno.token,solicitudBody)).status,404);
        const solicitada=await peticion('/oficina/reembolsos',oficinista.token,solicitudBody);assert.equal(solicitada.status,201,await solicitada.clone().text());const solicitudId=(await solicitada.json()).id;
        const detalleSolicitud=(await (await peticion('/oficina/reembolsos',oficinista.token)).json()).solicitudes.find((s:any)=>s.id===solicitudId);assert.equal(detalleSolicitud.pasajeros_solicitados.length,1);assert.ok(detalleSolicitud.pasajeros_solicitados[0].codigo);assert.equal(Number(detalleSolicitud.base_centavos),Number(detalleSolicitud.total_pagado_centavos));
        assert.equal((await (await peticion('/oficina/reembolsos',oficinista.token,solicitudBody)).json()).id,solicitudId);
        assert.equal((await peticion('/oficina/reembolsos/'+solicitudId+'/decision',ajeno.token,{aprobar:true,motivo:'Validación de prueba'})).status,404);
        assert.equal((await peticion('/oficina/reembolsos/'+solicitudId+'/decision',oficinista.token,{aprobar:true,motivo:''})).status,422);
        assert.equal((await peticion('/oficina/reembolsos/'+solicitudId+'/decision',oficinista.token,{aprobar:true,motivo:'Validación de prueba'})).status,204);
        const abonoUrl='/oficina/reembolsos/'+solicitudId+'/abono?clave='+randomUUID()+'&referencia=ABONO-PRUEBA';
        const evidencia=Buffer.from('%PDF-1.4\nPrueba de respaldo\n%%EOF');
        async function abonar(token:string,cuerpo= evidencia){return fetch(base+abonoUrl,{method:'POST',headers:{Cookie:'transporte_sesion='+token,Origin:process.env.FRONTEND_URL??'http://127.0.0.1:5173','Content-Type':'application/pdf','X-File-Name':'respaldo.pdf'},body:cuerpo});}
        assert.equal((await abonar(ajeno.token)).status,404);
        const abonada=await abonar(oficinista.token);assert.equal(abonada.status,200,await abonada.clone().text());const abonoId=(await abonada.json()).id;
        assert.equal((await (await abonar(oficinista.token)).json()).id,abonoId);
        assert.equal((await abonar(oficinista.token,Buffer.from('%PDF-1.4\nOtro respaldo\n%%EOF'))).status,409);
        assert.equal((await peticion('/oficina/reembolsos/'+solicitudId+'/respaldo',oficinista.token)).status,200);
        assert.equal((await peticion('/oficina/reembolsos/'+solicitudId+'/respaldo',ajeno.token)).status,404);
        // El asiento vuelve a estar disponible para los escenarios de compra de abajo.
        await db.query('RESET ROLE');
        await db.query("UPDATE transporte.reserva_asientos SET estado='LIBERADO' WHERE reserva_id=$1",[venta.reserva_id]);
        const ciudadesRespuesta=await peticion("/catalogos/ciudades",cliente.token);
        assert.equal(ciudadesRespuesta.status,200);
        assert.ok((await ciudadesRespuesta.json()).data.some((x:{id:string})=>x.id===ciudad1));
        const detalle=await peticion(`/viajes/${viaje}?origen_orden=1&destino_orden=2`,cliente.token);
        assert.equal(detalle.status,200);assert.equal((await detalle.json()).mapa.celdas.length,8);
        const dia=(await db.query("SELECT (salida AT TIME ZONE 'America/Guayaquil')::date::text fecha FROM transporte.viajes WHERE id=$1",[viaje])).rows[0].fecha;
        const busqueda=await peticion(`/viajes?origen_ciudad_id=${ciudad1}&destino_ciudad_id=${ciudad2}&fecha=${dia}&cantidad=1`,cliente.token);
        assert.equal(busqueda.status,200);assert.ok((await busqueda.json()).data.some((x:{viaje_id:string})=>x.viaje_id===viaje));
        assert.equal((await peticion("/reservas", "",{viaje_id:viaje,origen_orden:1,destino_orden:2,asiento_ids:[asiento3]})).status,401);
        const reservada=await peticion("/reservas",cliente.token,{viaje_id:viaje,origen_orden:1,destino_orden:2,asiento_ids:[asiento3],cliente_id:otro.id});
        assert.equal(reservada.status,201);const nueva=await reservada.json();assert.equal(nueva.asientos[0].codigo,"1C");
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/resumen`,otro.token)).status,404);
        // Caso original: tres fichas, cambiar solo un asiento y conservar los otros dos.
        const tresRespuesta=await peticion("/reservas",cliente.token,{viaje_id:viaje,origen_orden:1,destino_orden:2,asiento_ids:adicionales.slice(0,3)});
        assert.equal(tresRespuesta.status,201);const tres=await tresRespuesta.json();
        const tresAntes=await (await peticion(`/reservas/${tres.reserva_id}/resumen`,cliente.token)).json();
        const tresCambio=await peticion(`/reservas/${tres.reserva_id}/asientos`,cliente.token,{version:tresAntes.edicion_asientos_version,asiento_ids:[adicionales[0],adicionales[2],adicionales[3]]},"PUT");
        assert.equal(tresCambio.status,200);const tresDespues=await tresCambio.json();
        assert.deepEqual(tresDespues.asientos.map((a:any)=>a.reserva_asiento_id).sort(),tresAntes.asientos.map((a:any)=>a.reserva_asiento_id).sort());
        for (const propio of [adicionales[0],adicionales[2]]) assert.equal(tresDespues.asientos.find((a:any)=>a.asiento_id===propio).reserva_asiento_id,tresAntes.asientos.find((a:any)=>a.asiento_id===propio).reserva_asiento_id);
        assert.equal(tresDespues.expires_at,tresAntes.expires_at);
        assert.equal((await peticion(`/reservas/${tres.reserva_id}/asientos`,cliente.token,{version:tresDespues.edicion_asientos_version,asiento_ids:[adicionales[0],adicionales[2],adicionales[2]]},"PUT")).status,422);
        // No se amplía una reserva vencida ni se recupera mediante una edición.
        await db.query("RESET ROLE");
        await db.query("UPDATE transporte.reservas SET expires_at=now()-interval '1 minute' WHERE id=$1",[tres.reserva_id]);
        assert.equal((await peticion(`/reservas/${tres.reserva_id}/asientos`,cliente.token,{version:tresDespues.edicion_asientos_version,asiento_ids:[adicionales[0],adicionales[2],adicionales[1]]},"PUT")).status,409);
        const datosPasajero={contacto:{email:"prueba@example.com",telefono:"+593990000000"},pasajeros:[{reserva_asiento_id:nueva.asientos[0].reserva_asiento_id,nombres:"Prueba",apellidos:"Real",tipo_documento:"OTRO",documento:"PRUEBA",nacimiento:"1990-01-01",beneficio_codigo:null,respaldo_archivo_id:null,email:"acompanante@example.com",telefono:"+593990000001"}]};
        const guardado=await fetch(base+`/reservas/${nueva.reserva_id}/pasajeros`,{method:"PUT",headers:{cookie:`transporte_sesion=${cliente.token}`,origin:process.env.FRONTEND_URL??"http://127.0.0.1:5173","content-type":"application/json"},body:JSON.stringify(datosPasajero)});
        assert.equal(guardado.status,200);assert.equal((await guardado.json()).data[0].email,"acompanante@example.com");
        const cotizada=await peticion(`/reservas/${nueva.reserva_id}/cotizacion`,cliente.token,{});assert.equal(cotizada.status,201);const cot=await cotizada.json();assert.equal(cot.total_centavos,2345);assert.equal(cot.lineas[0].total_centavos,2345);
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/aceptar-cotizacion`,cliente.token,{version:cot.version})).status,204);
        const paraPago=await peticion(`/reservas/${nueva.reserva_id}/pago`,cliente.token);assert.equal(paraPago.status,200);assert.equal((await paraPago.json()).reserva.aceptada_version,cot.version);
        // Edición: mismo ID de reserva/ficha, retención intacta, cotización invalidada.
        const vigenteAntes=await (await peticion(`/reservas/${nueva.reserva_id}/resumen`,cliente.token)).json();
        const intentoSinComprobante=await peticion(`/reservas/${nueva.reserva_id}/intentos-pago`,cliente.token,{cuentaId:cuenta,clave:randomUUID()});
        assert.equal(intentoSinComprobante.status,201);const intentoPrevio=(await intentoSinComprobante.json()).id;
        const cambiar={version:vigenteAntes.edicion_asientos_version,asiento_ids:[asiento4]};
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/asientos`,otro.token,cambiar,"PUT")).status,404);
        const cambio=await peticion(`/reservas/${nueva.reserva_id}/asientos`,cliente.token,cambiar,"PUT");
        assert.equal(cambio.status,200);const despues=await cambio.json();
        assert.equal(despues.reserva_id,nueva.reserva_id); assert.equal(despues.expires_at,vigenteAntes.expires_at);
        assert.equal(despues.asientos[0].reserva_asiento_id,nueva.asientos[0].reserva_asiento_id);
        assert.equal(despues.asientos[0].asiento_id,asiento4);assert.equal(despues.pasajeros[0].documento,"PRUEBA");
        assert.equal(despues.aceptada_version,null);assert.equal(despues.cotizacion,null);
        assert.equal((await db.query("SELECT estado FROM transporte.intentos_pago WHERE id=$1",[intentoPrevio])).rows[0].estado,"ANULADO");
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/aceptar-cotizacion`,cliente.token,{version:cot.version})).status,409);
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/asientos`,cliente.token,cambiar,"PUT")).status,409);
        assert.equal((await peticion(`/reservas/${nueva.reserva_id}/asientos`,cliente.token,{version:despues.edicion_asientos_version,asiento_ids:[asiento]},"PUT")).status,409);
        const sinCambios=await peticion(`/reservas/${nueva.reserva_id}/asientos`,cliente.token,{version:despues.edicion_asientos_version,asiento_ids:[asiento4]},"PUT");
        assert.equal(sinCambios.status,200);assert.equal((await sinCambios.json()).edicion_asientos_version,despues.edicion_asientos_version);
        const retenida=await (await peticion(`/reservas/${nueva.reserva_id}/resumen`,cliente.token)).json();
        assert.equal(retenida.asientos[0].asiento_id,asiento4);
        assert.equal((await db.query("SELECT estado FROM transporte.reserva_asientos WHERE reserva_id=$1",[reserva])).rows[0].estado,"CONFIRMADO");
        // Categoría sin beneficio configurado: sigue siendo niño, sin descuento inventado.
        const menor={...datosPasajero,pasajeros:datosPasajero.pasajeros.map(p=>({...p,tipo_pasajero:"NINO",nacimiento:"2020-06-12"}))};
        const menorRespuesta=await peticion(`/reservas/${nueva.reserva_id}/pasajeros`,cliente.token,menor,"PUT");
        assert.equal(menorRespuesta.status,200);const menorDatos=(await menorRespuesta.json()).data[0];
        assert.equal(menorDatos.tipo_pasajero,"NINO");assert.equal(menorDatos.beneficio_codigo,null);
        const cotMenor=await (await peticion(`/reservas/${nueva.reserva_id}/cotizacion`,cliente.token,{})).json();
        assert.equal(cotMenor.descuento_centavos,0);assert.equal(cotMenor.lineas[0].tipo_pasajero,"NINO");
        const pagoMenor=await (await peticion(`/reservas/${nueva.reserva_id}/pago`,cliente.token)).json();
        assert.equal(pagoMenor.pasajeros[0].categoria,"Niño");


        assert.equal(
          (await peticion(`/reservas/${rid}/pago`, otro.token)).status,
          404,
        );
        assert.equal(
          (await peticion(`/reservas/${rid}/boleto/qr`, cliente.token)).status,
          409,
        );
        const intentoRespuesta = await peticion(
          `/reservas/${rid}/intentos-pago`,
          cliente.token,
          { cuentaId: cuenta, clave: randomUUID() },
        );
        assert.equal(intentoRespuesta.status, 201);
        const iid = (await intentoRespuesta.json()).id;
        const qr = (await import("qrcode")).default;
        const png = await qr.toBuffer("COMPROBANTE DE PRUEBA");
        const subir = () =>
          fetch(
            `${base}/reservas/${rid}/comprobantes?intento_id=${iid}&referencia=HTTP`,
            {
              method: "POST",
              headers: {
                cookie: `transporte_sesion=${cliente.token}`,
                origin: process.env.FRONTEND_URL ?? "http://127.0.0.1:5173",
                "content-type": "image/png",
                "x-file-name": "prueba.png",
              },
              body: new Uint8Array(png),
            },
          );
        const carga = await subir();
        assert.equal(carga.status, 202);
        const resCarga = await carga.json();
        assert.equal(resCarga.estado, "PROCESANDO");
        let pagoActual: {
          intento?: { estado: string };
          comprobante?: { id: string; mime: string; nombre: string };
        } | null = null;
        for (let intento = 0; intento < 30; intento++) {
          const rPago = await peticion(`/reservas/${rid}/pago`, cliente.token);
          pagoActual = await rPago.json();
          if (pagoActual?.comprobante?.id) break;
          await new Promise((r) => setTimeout(r, 150));
        }
        assert.ok(pagoActual?.comprobante?.id, "El comprobante de imagen debe convertirse a WebP en segundo plano");
        assert.equal(pagoActual.comprobante.mime, "image/webp");
        assert.ok(pagoActual.comprobante.nombre.endsWith(".webp"));
        const cid = pagoActual.comprobante.id;
        const reservaEnRevision=await (await peticion(`/reservas/${rid}/resumen`,cliente.token)).json();
        assert.equal(reservaEnRevision.asientos_editables,false);
        assert.equal((await peticion(`/reservas/${rid}/asientos`,cliente.token,{version:reservaEnRevision.edicion_asientos_version,asiento_ids:[asiento2]},"PUT")).status,409);
        const reservaConfirmada=await (await peticion(`/reservas/${reserva}/resumen`,cliente.token)).json();
        assert.equal(reservaConfirmada.asientos_editables,false);
        assert.equal((await peticion(`/reservas/${reserva}/asientos`,cliente.token,{version:reservaConfirmada.edicion_asientos_version,asiento_ids:[asiento]},"PUT")).status,409);
        assert.equal(
          (await (await subir()).json()).id,
          cid,
          "reintentar la misma carga no crea otro comprobante",
        );
        assert.equal((await fetch(`${base}/mis-viajes`)).status,401);
        const listaRevision=await peticion('/mis-viajes?seccion=proximos',cliente.token);
        assert.equal(listaRevision.status,200,JSON.stringify(await listaRevision.clone().json()));
        assert.ok((await listaRevision.json()).data.some((v:{reserva_id:string;estado:string})=>v.reserva_id===rid&&v.estado==='PAGO_EN_VERIFICACION'));
        const listaAjena=await peticion('/mis-viajes?seccion=proximos',otro.token);
        assert.equal((await listaAjena.json()).data.length,0);
        assert.equal((await peticion(`/mis-viajes/${rid}`,otro.token)).status,404);
        assert.equal((await peticion('/mis-viajes?seccion=incorrecta',cliente.token)).status,422);
        assert.equal(
          (await peticion(`/reservas/${rid}/boleto/qr`, cliente.token)).status,
          409,
        );
        assert.equal(
          (
            await peticion(
              `/pagos/comprobantes/${cid}/revision`,
              cliente.token,
              { aprobar: true, motivo: "", version: 1 },
            )
          ).status,
          404,
        );
        perderRespuestaCommit = true;
        const decision = await peticion(
          `/pagos/comprobantes/${cid}/revision`,
          admin.token,
          { aprobar: true, motivo: "", version: 1 },
        );
        assert.equal(
          decision.status,
          503,
          JSON.stringify(await decision.clone().json()),
        );
        const datos = await (
          await peticion(`/reservas/${rid}/pago`, cliente.token)
        ).json();
        assert.equal(datos.documento.estado, "LISTO");
        const listaConfirmada=await peticion('/mis-viajes?seccion=proximos&estado=CONFIRMADA',cliente.token);
        assert.ok((await listaConfirmada.json()).data.some((v:{reserva_id:string;archivo_id:string})=>v.reserva_id===rid&&v.archivo_id===datos.documento.archivoId));
        const documento = await peticion(
          `/reservas/${rid}/archivos/${datos.documento.archivoId}`,
          cliente.token,
        );
        assert.equal(documento.status, 200);
        assert.equal(
          Buffer.from(await documento.arrayBuffer())
            .subarray(0, 5)
            .toString(),
          "%PDF-",
        );
        assert.equal(
          (
            await peticion(
              `/reservas/${rid}/archivos/${datos.documento.archivoId}`,
              otro.token,
            )
          ).status,
          404,
        );
        assert.equal(
          (await peticion(`/reservas/${rid}/boleto/qr`, cliente.token)).status,
          200,
        );
        const walletRes = await peticion(`/reservas/${rid}/google-wallet`, cliente.token);
        assert.equal(walletRes.status, 200);
        const walletData = await walletRes.json() as { disponible: boolean; modo: string; vistaPrevia?: { barcode: string } };
        assert.equal(walletData.disponible, false);
        assert.equal(walletData.modo, "DEMO_SIN_CREDENCIALES");
        assert.equal(walletData.vistaPrevia?.barcode, datos.documento.qrId);
        assert.equal(
          (await peticion(`/pagos/compras/${datos.compra.id}/google-wallet`, cliente.token)).status,
          200,
        );
        assert.equal(
          (await peticion(`/pagos/compras/${datos.compra.id}/google-wallet`, otro.token)).status,
          404,
        );
        await db.query("RESET ROLE");
        const personalBus = await usuario();
        await db.query(
          "INSERT INTO transporte.membresias(cooperativa_id,usuario_id,rol_id) SELECT $1,$2,id FROM transporte.roles WHERE codigo='PERSONAL_BUS'",
          [coop, personalBus.id],
        );
        assert.equal(
          (await peticion(`/abordaje/boletos/${datos.documento.qrId}`, cliente.token)).status,
          403,
        );
        const consAb = await peticion(`/abordaje/boletos/${datos.documento.qrId}`, personalBus.token);
        assert.equal(consAb.status, 200, JSON.stringify(await consAb.clone().text()));
        const bodyAb = await consAb.json() as {
          boleto: { qrId: string; estado: string };
          pasajeros: Array<{ reservaAsientoId: string; abordado: boolean }>;
        };
        assert.equal(bodyAb.boleto.qrId, datos.documento.qrId);
        assert.ok(bodyAb.pasajeros.length >= 1);
        assert.equal(bodyAb.pasajeros[0].abordado, false);
        const claveAb = randomUUID();
        const regAb = await peticion("/abordaje/registrar", personalBus.token, {
          qrId: datos.documento.qrId,
          reservaAsientoId: bodyAb.pasajeros[0].reservaAsientoId,
          clave: claveAb,
        });
        assert.equal(regAb.status, 201, JSON.stringify(await regAb.clone().text()));
        const resAb = await regAb.json() as { abordajeId: string; boleto: { pasajeros: Array<{ abordado: boolean }> } };
        assert.equal(resAb.boleto.pasajeros[0].abordado, true);
        assert.equal(
          (
            await peticion("/abordaje/registrar", personalBus.token, {
              qrId: datos.documento.qrId,
              reservaAsientoId: bodyAb.pasajeros[0].reservaAsientoId,
              clave: claveAb,
            })
          ).status,
          201,
        );
        assert.equal(
          (
            await peticion("/abordaje/registrar", personalBus.token, {
              qrId: datos.documento.qrId,
              reservaAsientoId: bodyAb.pasajeros[0].reservaAsientoId,
              clave: randomUUID(),
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await peticion(`/pagos/comprobantes/${cid}/revision`, admin.token, {
              aprobar: true,
              motivo: "",
              version: 1,
            })
          ).status,
          200,
          "la decisión repetida es idempotente",
        );
      } finally {
        await new Promise<void>((r, e) =>
          servidor.close((err) => (err ? e(err) : r())),
        );
        apiPool.connect = original;
        apiPool.query = queryOriginal;
        await apiPool.end();
        assert.ok(temporal.startsWith(resolve(tmpdir(), "pagos-http-")));
        await rm(temporal, { recursive: true, force: true });
      }
    } finally {
      await db.query("ROLLBACK");
      db.release();
      await pool.end();
    }
  },
);
