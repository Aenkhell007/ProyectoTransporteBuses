import type { Request, Router } from 'express';
import type { PoolClient } from 'pg';
import { randomBytes } from 'node:crypto';
import { consultarLote } from '../lecturas';
import { hashToken } from '../sesion';
import { uuid } from '../pagos/validacion';
import { cedulaValida } from '../auth/validation';
import { enviarCorreo, enlacePlataforma } from '../auth/brevo';
import { ErrorOperacion, exigir, texto } from './validacion';

type SesionOperacion = <T>(req: Request, fn: (db: PoolClient) => Promise<T>) => Promise<T>;

async function ambitoOperacionOFlota(db: PoolClient, req: Request) {
  const solicitada = req.query.cooperativaId ? uuid(req.query.cooperativaId) : null;
  const bloquearEnConsulta = req.method !== 'GET' && solicitada !== null;
  const disponibles = (
    await db.query(
      `SELECT id, nombre,
        CASE WHEN $1::boolean AND id = $2::uuid
          THEN pg_advisory_xact_lock(hashtextextended('operacion:' || id::text, 0)) IS NOT NULL
          ELSE false
        END AS bloqueada
       FROM transporte.cooperativas
       WHERE activa AND (transporte.puede('operacion.admin', id) OR transporte.puede('flota.admin', id))
       ORDER BY nombre`,
      [bloquearEnConsulta, solicitada],
    )
  ).rows;
  const id = solicitada ?? disponibles[0]?.id;
  if (!id || !disponibles.some((c) => c.id === id)) {
    throw new ErrorOperacion(403, 'No tienes permiso para gestionar el personal de esta cooperativa.');
  }
  if (req.method !== 'GET' && !bloquearEnConsulta) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['operacion:' + id]);
  }
  return { id, disponibles: disponibles.map(({ id: cid, nombre }) => ({ id: cid, nombre })) };
}

export function registrarRutasPersonal(router: Router, contexto: SesionOperacion) {
  // Gestión autónoma de choferes (PERSONAL_BUS) e indisponibilidades por cooperativa.
  router.get('/personal', async (req, res, next) => {
    try {
      res.json(
        await contexto(req, async (db) => {
          const scope = await ambitoOperacionOFlota(db, req);
          const [coopRows, conductoresRows, indispRows, busesTitularRows] = await consultarLote(db, [
            {
              sql: 'SELECT id,nombre,ambito_operacion,provincia FROM transporte.cooperativas WHERE id=$1',
              valores: [scope.id],
            },
            {
              sql: `SELECT u.id,u.nombres,u.apellidos,u.email,u.tipo_documento,u.documento,u.telefono,
                    u.activo AS activo_usuario,m.activa AS membresia_activa,u.email_verificado_at,u.version
                    FROM transporte.membresias m
                    JOIN transporte.roles r ON r.id=m.rol_id
                    JOIN transporte.usuarios u ON u.id=m.usuario_id
                    WHERE m.cooperativa_id=$1 AND r.codigo='PERSONAL_BUS'
                    ORDER BY m.activa DESC, u.nombres, u.apellidos`,
              valores: [scope.id],
            },
            {
              sql: `SELECT ic.id,ic.conductor_id,u.nombres||' '||u.apellidos AS conductor_nombre,ic.desde,ic.hasta,ic.motivo
                    FROM transporte.indisponibilidades_conductor ic
                    JOIN transporte.usuarios u ON u.id=ic.conductor_id
                    WHERE ic.cooperativa_id=$1 AND ic.hasta >= now() - interval '1 day'
                    ORDER BY ic.desde`,
              valores: [scope.id],
            },
            {
              sql: `SELECT id,unidad,conductor_principal_id,conductor_secundario_id
                    FROM transporte.buses
                    WHERE cooperativa_id=$1 AND activo
                      AND (conductor_principal_id IS NOT NULL OR conductor_secundario_id IS NOT NULL)
                    ORDER BY unidad`,
              valores: [scope.id],
            },
          ]);

          const busesPorConductor = new Map<string, Array<{ id: string; unidad: string; rol: 'PRINCIPAL' | 'SECUNDARIO' }>>();
          for (const b of busesTitularRows as any[]) {
            if (b.conductor_principal_id) {
              const arr = busesPorConductor.get(b.conductor_principal_id) ?? [];
              arr.push({ id: b.id, unidad: b.unidad, rol: 'PRINCIPAL' });
              busesPorConductor.set(b.conductor_principal_id, arr);
            }
            if (b.conductor_secundario_id) {
              const arr = busesPorConductor.get(b.conductor_secundario_id) ?? [];
              arr.push({ id: b.id, unidad: b.unidad, rol: 'SECUNDARIO' });
              busesPorConductor.set(b.conductor_secundario_id, arr);
            }
          }

          return {
            cooperativa: coopRows[0],
            cooperativas: scope.disponibles,
            conductores: (conductoresRows as any[]).map((c) => ({
              ...c,
              buses_titular: busesPorConductor.get(c.id) ?? [],
            })),
            indisponibilidades: indispRows,
          };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.post('/personal', async (req, res, next) => {
    try {
      const b = req.body ?? {};
      const nombres = texto(b.nombres, 100);
      const apellidos = texto(b.apellidos, 100);
      const email = texto(b.email, 254).toLowerCase();
      exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Correo electrónico no válido.');
      const tipoDocumento = String(b.tipoDocumento ?? 'CEDULA').trim().toUpperCase();
      exigir(['CEDULA', 'PASAPORTE', 'OTRO'].includes(tipoDocumento), 'Tipo de documento no válido.');
      const documento = texto(b.documento, 30);
      exigir(tipoDocumento !== 'CEDULA' || cedulaValida(documento), 'La cédula no supera el dígito de control.');
      const telRaw = typeof b.telefono === 'string' ? b.telefono.trim() : '';
      exigir(!telRaw || /^\+5939\d{8}$/.test(telRaw), 'Usa un celular ecuatoriano con +5939 y ocho dígitos (o déjalo vacío).');
      const enviarInvitacion = b.enviarInvitacion !== false;

      let tokenInvitacion: string | null = null;
      let emailDestino: string | null = null;

      const resultado = await contexto(req, async (db) => {
        const scope = await ambitoOperacionOFlota(db, req);
        const uid = (
          await db.query('SELECT transporte.cooperativa_guardar_chofer($1,NULL,$2::jsonb) AS id', [
            scope.id,
            JSON.stringify({ nombres, apellidos, tipoDocumento, documento, email, telefono: telRaw }),
          ])
        ).rows[0].id as string;

        if (enviarInvitacion) {
          tokenInvitacion = randomBytes(32).toString('base64url');
          await db.query('SAVEPOINT sp_inv_chofer');
          try {
            emailDestino = (
              await db.query('SELECT transporte.cooperativa_preparar_invitacion_chofer($1,$2,$3) AS email', [
                scope.id,
                uid,
                hashToken(tokenInvitacion),
              ])
            ).rows[0]?.email ?? null;
            await db.query('RELEASE SAVEPOINT sp_inv_chofer');
          } catch {
            await db.query('ROLLBACK TO SAVEPOINT sp_inv_chofer');
            await db.query('RELEASE SAVEPOINT sp_inv_chofer');
            tokenInvitacion = null;
          }
        }
        return { id: uid };
      });

      let correoAceptado = false;
      if (tokenInvitacion && emailDestino) {
        const link = enlacePlataforma('/aceptar-invitacion');
        link.hash = new URLSearchParams({ token: tokenInvitacion }).toString();
        try {
          await enviarCorreo(
            emailDestino,
            'Invitación como chofer en Gran Continental',
            `Has recibido acceso como personal de bus en Gran Continental. Establece tu contraseña mediante este enlace, válido por una hora: ${link.toString()}`,
          );
          correoAceptado = true;
        } catch {
          /* No propagar falla SMTP; el chofer queda creado y se puede reenviar la invitación. */
        }
      }

      res.status(201).json({
        ...resultado,
        correoAceptado,
        mensaje: correoAceptado
          ? 'Chofer registrado y correo de activación enviado.'
          : 'Chofer registrado en la cooperativa. Puedes reenviar su enlace de activación.',
      });
    } catch (e) {
      next(e);
    }
  });

  router.put('/personal/:id/estado', async (req, res, next) => {
    try {
      const uid = uuid(req.params.id);
      const activa = req.body?.activa;
      exigir(typeof activa === 'boolean', 'Indica si deseas activar o desactivar al chofer.');
      res.json(
        await contexto(req, async (db) => {
          const scope = await ambitoOperacionOFlota(db, req);
          await db.query('SELECT transporte.cooperativa_toggle_chofer($1,$2,$3)', [scope.id, uid, activa]);
          return { mensaje: activa ? 'Chofer activado correctamente.' : 'Chofer desactivado.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.post('/personal/:id/invitacion', async (req, res, next) => {
    try {
      const uid = uuid(req.params.id);
      const tokenInvitacion = randomBytes(32).toString('base64url');
      const emailDestino = await contexto(req, async (db) => {
        const scope = await ambitoOperacionOFlota(db, req);
        return (
          await db.query('SELECT transporte.cooperativa_preparar_invitacion_chofer($1,$2,$3) AS email', [
            scope.id,
            uid,
            hashToken(tokenInvitacion),
          ])
        ).rows[0].email as string;
      });
      const link = enlacePlataforma('/aceptar-invitacion');
      link.hash = new URLSearchParams({ token: tokenInvitacion }).toString();
      let correoAceptado = false;
      try {
        await enviarCorreo(
          emailDestino,
          'Invitación como chofer en Gran Continental',
          `Has recibido acceso como personal de bus en Gran Continental. Establece tu contraseña mediante este enlace, válido por una hora: ${link.toString()}`,
        );
        correoAceptado = true;
      } catch {
        /* No exponer token */
      }
      res.json({
        correoAceptado,
        mensaje: correoAceptado
          ? 'Enlace de activación enviado al correo del chofer.'
          : 'No se pudo confirmar el envío del correo. Inténtalo nuevamente en un minuto.',
      });
    } catch (e) {
      next(e);
    }
  });

  router.post('/indisponibilidades-conductor', async (req, res, next) => {
    try {
      const b = req.body ?? {};
      const conductorId = uuid(b.conductorId);
      const motivo = texto(b.motivo ?? 'Descanso', 120);
      const desdeMs = Date.parse(String(b.desde ?? ''));
      const hastaMs = Date.parse(String(b.hasta ?? ''));
      exigir(Number.isFinite(desdeMs) && Number.isFinite(hastaMs) && hastaMs > desdeMs, 'Indica un intervalo válido (hasta debe ser posterior a desde).');
      const desdeIso = new Date(desdeMs).toISOString();
      const hastaIso = new Date(hastaMs).toISOString();

      res.status(201).json(
        await contexto(req, async (db) => {
          const scope = await ambitoOperacionOFlota(db, req);
          const valido = (
            await db.query(
              `SELECT 1 FROM transporte.membresias m
               JOIN transporte.roles r ON r.id=m.rol_id
               JOIN transporte.usuarios u ON u.id=m.usuario_id
               WHERE m.cooperativa_id=$1 AND m.usuario_id=$2 AND m.activa AND u.activo AND r.codigo='PERSONAL_BUS' LIMIT 1`,
              [scope.id, conductorId],
            )
          ).rowCount;
          exigir(valido, 'Selecciona un chofer activo de tu cooperativa.');
          const conflictoViaje = (
            await db.query(
              `SELECT 1 FROM transporte.viajes
               WHERE cooperativa_id=$1
                 AND estado IN ('BORRADOR','PUBLICADO','EN_RUTA')
                 AND (conductor_id=$2 OR conductor_secundario_id=$2)
                 AND salida < $4::timestamptz AND liberacion_bus > $3::timestamptz
               LIMIT 1`,
              [scope.id, conductorId, desdeIso, hastaIso],
            )
          ).rowCount;
          exigir(!conflictoViaje, 'El chofer tiene un viaje asignado en ese intervalo. Reasígnalo primero.');
          const row = (
            await db.query(
              `INSERT INTO transporte.indisponibilidades_conductor (cooperativa_id,conductor_id,desde,hasta,motivo)
               VALUES ($1,$2,$3::timestamptz,$4::timestamptz,$5)
               RETURNING id,conductor_id,desde,hasta,motivo`,
              [scope.id, conductorId, desdeIso, hastaIso, motivo],
            )
          ).rows[0];
          return { indisponibilidad: row, mensaje: 'Indisponibilidad del chofer registrada.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });

  router.delete('/indisponibilidades-conductor/:id', async (req, res, next) => {
    try {
      const idIndisp = uuid(req.params.id);
      res.json(
        await contexto(req, async (db) => {
          const scope = await ambitoOperacionOFlota(db, req);
          const r = await db.query(
            'DELETE FROM transporte.indisponibilidades_conductor WHERE id=$1 AND cooperativa_id=$2 RETURNING id',
            [idIndisp, scope.id],
          );
          if (!r.rowCount) throw new ErrorOperacion(404, 'Registro de indisponibilidad no encontrado.');
          return { mensaje: 'Indisponibilidad eliminada.' };
        }),
      );
    } catch (e) {
      next(e);
    }
  });
}
