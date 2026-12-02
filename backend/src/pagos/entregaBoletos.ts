import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { pool } from '../database';
import { correoConfigurado, enviarCorreo, ErrorCorreo } from '../auth/brevo';
import { leerArchivo } from './archivos';

export const backendEntregaId = () =>
  process.env.BACKEND_ID?.trim() ||
  createHash('sha256').update(hostname() + ':' + resolve(__dirname, '../..')).digest('hex');

type Canal = 'EMAIL';
export type Entrega = {
  notificacion_id: string;
  canal: Canal;
  compra_id: string;
  codigo: string;
  email: string;
  archivo_clave: string;
};

export function canalesEntrega() {
  const corte = process.env.BOLETOS_DESDE;
  const fecha = !!corte && /^\d{4}-\d{2}-\d{2}T/.test(corte) && Number.isFinite(Date.parse(corte));
  return {
    EMAIL: fecha && process.env.BOLETOS_EMAIL_ACTIVO === 'true' && correoConfigurado(),
  };
}

export async function entregar(n: Entrega, pdf: Buffer) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(n.email))
    throw new Error('CORREO_NO_VALIDO');
  const codigoLimpio = n.codigo.replace(/[<>&"]/g, '');
  const nombreArchivo = `boleto-${n.codigo.replace(/[^a-z0-9-]/gi, '') || 'viaje'}.pdf`;
  const htmlContent = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden">',
    '<div style="background:#CB102E;color:#ffffff;padding:16px 20px"><h1 style="margin:0;font-size:18px">Tu boleto está confirmado</h1></div>',
    '<div style="height:4px;background:#00833E"></div>',
    '<div style="padding:20px;color:#1A2A33;font-size:14px;line-height:1.5">',
    `<p style="margin-top:0">Hola, tu compra con código <strong>${codigoLimpio}</strong> fue aprobada.</p>`,
    '<p>Adjuntamos tu boleto electrónico en formato <strong>PDF</strong> con el código QR de identificación y el detalle de tus asientos y tarifa.</p>',
    '<p style="margin-bottom:0;color:#475569;font-size:13px">Conserva este documento y presenta tu cédula o documento de identidad al abordar.</p>',
    '</div></div>',
  ].join('');
  const r = await enviarCorreo(
    n.email,
    'Tu boleto ' + n.codigo + ' — Boleto electrónico',
    'Tu compra está confirmada. Adjuntamos tu boleto PDF con los pasajeros y el QR de identificación. Conserva este documento y presenta tu identificación al viajar.',
    {
      idempotencyKey: n.notificacion_id,
      htmlContent,
      adjuntos: [{ name: nombreArchivo, content: pdf.toString('base64') }],
    },
  );
  return r.messageId;
}

export function errorEntrega(e: unknown) {
  if (e instanceof ErrorCorreo) {
    return e.codigo === 'duplicate_parameter'
      ? 'ACEPTADO_DUPLICADO'
      : e.estado === 429 || e.estado >= 500
        ? 'REINTENTABLE'
        : 'PROVEEDOR_RECHAZO';
  }
  return e instanceof Error && e.message === 'CORREO_NO_VALIDO'
    ? 'CORREO_NO_VALIDO'
    : 'RESULTADO_DESCONOCIDO';
}

export async function procesarEntregas(deps = { db: pool, leer: leerArchivo, enviar: entregar }) {
  const canales = canalesEntrega();
  if (!canales.EMAIL) return;
  for (let i = 0; i < 5; i++) {
    const n = (
      await deps.db.query('SELECT * FROM transporte.reclamar_entrega_boleto($1,$2,$3)', [
        'EMAIL',
        process.env.BOLETOS_DESDE,
        backendEntregaId(),
      ])
    ).rows[0] as Entrega | undefined;
    if (!n) break;
    let referencia: string | null = null;
    let error: string | null = null;
    let aceptado = false;
    try {
      const pdf = await deps.leer(n.archivo_clave);
      referencia = await deps.enviar(n, pdf);
      aceptado = true;
    } catch (e) {
      error = errorEntrega(e);
      if (error === 'ACEPTADO_DUPLICADO') {
        aceptado = true;
        error = null;
      }
    }
    await deps.db.query('SELECT transporte.finalizar_entrega_boleto($1,$2,$3,$4)', [
      n.notificacion_id,
      aceptado,
      referencia,
      error,
    ]);
  }
}

let procesandoEntregas = false;
let entregaPendiente = false;

export function dispararEntregas(): void {
  entregaPendiente = true;
  if (!procesandoEntregas) void ejecutarEntregas();
}

async function ejecutarEntregas() {
  procesandoEntregas = true;
  try {
    do {
      entregaPendiente = false;
      await procesarEntregas();
    } while (entregaPendiente);
  } catch {
    console.error('No se pudo procesar la cola de boletos.');
  } finally {
    procesandoEntregas = false;
  }
}

export function iniciarEntregas() {
  dispararEntregas();
  const timer = setInterval(dispararEntregas, 60000);
  timer.unref();
  return () => clearInterval(timer);
}
