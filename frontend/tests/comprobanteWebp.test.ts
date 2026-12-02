import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatoComprobantePermitido,
  validarComprobante,
} from '../src/features/pagos/validarComprobante';

test('formatoComprobantePermitido acepta WebP cuando la cooperativa admite JPG o PNG', () => {
  const politicaSoloJpgPng = {
    maxBytes: 5 * 1024 * 1024,
    mimes: ['image/jpeg', 'image/png', 'application/pdf'],
  };
  assert.equal(formatoComprobantePermitido('image/webp', politicaSoloJpgPng), true);
  assert.equal(formatoComprobantePermitido('application/pdf', politicaSoloJpgPng), true);

  const politicaSoloPdf = {
    maxBytes: 5 * 1024 * 1024,
    mimes: ['application/pdf'],
  };
  assert.equal(formatoComprobantePermitido('image/webp', politicaSoloPdf), false);
});

test('validarComprobante valida cabeceras reales de PNG, WebP y PDF', async () => {
  const pngFile = new File(
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])],
    'comprobante.png',
    { type: 'image/png' },
  );
  const resPng = await validarComprobante([pngFile]);
  assert.equal(resPng.mime, 'image/png');

  const webpFile = new File(
    [new Uint8Array([82, 73, 70, 70, 16, 0, 0, 0, 87, 69, 66, 80])],
    'captura.webp',
    { type: 'image/webp' },
  );
  const resWebp = await validarComprobante([webpFile], {
    maxBytes: 1024 * 1024,
    mimes: ['image/jpeg', 'image/png'],
  });
  assert.equal(resWebp.mime, 'image/webp');

  const pdfFile = new File(
    [new TextEncoder().encode('%PDF-1.4\n%%EOF')],
    'recibo.pdf',
    { type: 'application/pdf' },
  );
  const resPdf = await validarComprobante([pdfFile]);
  assert.equal(resPdf.mime, 'application/pdf');

  const falsoWebp = new File(
    [new TextEncoder().encode('no es webp realmente')],
    'falso.webp',
    { type: 'image/webp' },
  );
  await assert.rejects(validarComprobante([falsoWebp]), /no corresponde/i);
});
