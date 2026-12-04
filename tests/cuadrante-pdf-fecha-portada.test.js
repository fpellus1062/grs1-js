const test = require('node:test');
const assert = require('node:assert/strict');
const pdfmake = require('pdfmake');
const db = require('../src/config/db');
const service = require('../src/services/cuadrantePdf.service');

test('cada fecha con datos genera su propia portada, parte y resumen, y el pie no incluye usuario ni sello', async (t) => {
  const docs = [];
  t.mock.method(db, 'query', async (query) => {
    if (typeof query === 'string') {
      return { rows: [{ id_unidad: 'GRS1', poblacion: 'Valdemoro' }] };
    }
    return { rows: [
      { fecha: '2027-01-21', peloton: 'PLANA', nombre_completo: 'Agente' },
      { fecha: '2027-01-10', peloton: 'PLANA', nombre_completo: 'Agente' },
    ] };
  });
  t.mock.method(pdfmake, 'createPdf', (doc) => {
    docs.push(doc);
    return { getBuffer: async () => Buffer.from('PDF') };
  });
  const response = { setHeader() {}, end() {} };
  const args = { anio: 2027, mes: 1, ars_unidad_id: 'GRS1', user: { nombre: 'Usuario' } };
  await service.exportarPdf(response, {
    ...args,
    fechas: ['2027-01-21', '2027-01-05', '2027-01-10'],
  });
  await service.exportarPdf(response, { ...args, fechas: [] });

  const portadas = docs[0].content.filter((c) => c.stack && c.stack[3]);
  assert.equal(portadas.length, 2);
  assert.equal(portadas[0].pageBreak, undefined);
  assert.equal(portadas[1].pageBreak, 'before');
  assert.match(portadas[0].stack[3].text, /10 de enero de 2027/);
  assert.match(portadas[1].stack[3].text, /21 de enero de 2027/);
  assert.equal(docs[0].content.length, 6);
  assert.equal(docs[1].content.filter((c) => c.stack && c.stack[3]).length, 2);
  const footer = docs[0].footer(1, 2);
  assert.match(footer.columns[0].text, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/);
  assert.equal(footer.columns[1].text, '1/2');
  assert.equal(footer.columns.length, 2);
});
