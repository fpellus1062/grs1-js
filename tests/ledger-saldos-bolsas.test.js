const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Writable } = require('node:stream');
const ExcelJS = require('exceljs');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones-reglas.service');
const controller = require('../src/controllers/asignaciones-reglas.controller');

test('los saldos por bolsa incluyen el histórico hasta el periodo seleccionado', async (t) => {
  const queries = [];
  t.mock.method(db, 'query', async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [] };
  });
  await service.getLedgerSaldosMensuales({ arsUnidadId: 'GRS1', anio: 2027, mes: 2 });
  await service.getLedgerSaldosMensuales({ arsUnidadId: 'GRS1', anio: 2027 });
  await service.getLedgerSaldosMensuales({ arsUnidadId: 'GRS1' });
  for (const { sql } of queries) {
    assert.match(sql, /COALESCE\(NULLIF\(m\.bolsa, ''\), 'normal'\) = 'especial' THEN m\.signo \* m\.cantidad_dias/);
    assert.match(sql, /COALESCE\(NULLIF\(m\.bolsa, ''\), 'normal'\) = 'normal' THEN m\.signo \* m\.cantidad_dias/);
    assert.match(sql, /AS saldo_especial/);
    assert.match(sql, /AS saldo_normal/);
    for (const [bolsa, signo, field] of [
      ['especial', 1, 'devengado_especial'],
      ['especial', -1, 'disfrutado_especial'],
      ['normal', 1, 'devengado_normal'],
      ['normal', -1, 'disfrutado_normal'],
    ]) {
      assert.ok(sql.includes(
        `SUM(CASE WHEN COALESCE(NULLIF(m.bolsa, ''), 'normal') = '${bolsa}' AND m.signo = ${signo} THEN m.cantidad_dias ELSE 0 END) AS ${field}`
      ));
      assert.ok(sql.includes(`COALESCE(mx.${field}, 0)::numeric(12,2) AS ${field}`));
    }
    assert.match(sql, /COALESCE\(mx\.saldo_especial, 0\) \+ COALESCE\(mx\.saldo_normal, 0\)\)::numeric\(12,2\) AS saldo_total/);
  }
  assert.match(queries[0].sql, /m\.anio < \$2 OR \(m\.anio = \$2 AND m\.mes <= \$3\)/);
  assert.deepEqual(queries[0].params, ['GRS1', 2027, 2]);
  assert.match(queries[1].sql, /m\.anio <= \$2/);
  assert.deepEqual(queries[2].params, ['GRS1']);
  assert.doesNotMatch(queries[2].sql, /AND m\.anio <=/);
});

test('la tabla muestra los cuatro acumulados y los tres saldos por bolsa', () => {
  let columns;
  const app = {};
  class Tabulator {
    constructor(_el, options) { columns = options.columns; }
    on() {}
  }
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-ledger.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testEnsureSaldos = ensureSaldosTabulator; })();'
  );
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app, Tabulator },
    document: { getElementById: () => ({}) },
  }, { filename });
  app.testEnsureSaldos();
  const amounts = columns.slice(-7);
  assert.deepEqual(Array.from(amounts, (col) => col.field), [
    'devengado_especial', 'disfrutado_especial', 'devengado_normal',
    'disfrutado_normal', 'saldo_especial', 'saldo_normal', 'saldo_total',
  ]);
  assert.ok(amounts.every((col) => col.width >= 120 && col.headerWordWrap && col.sorter === 'number'));
  assert.match(amounts[0].formatter({ getValue: () => 4.5 }), />4,5</);
  assert.match(amounts[1].formatter({ getValue: () => 2.25 }), /text-danger.*>2,25</);
  assert.match(amounts[5].formatter({ getValue: () => -2 }), /text-danger.*>-2</);
  assert.match(amounts[6].formatter({ getValue: () => 3 }), />3</);
});

test('Excel conserva las columnas anteriores y exporta los acumulados de ambas bolsas', async (t) => {
  t.mock.method(service, 'getLedgerSaldosMensuales', async () => [{
    tip: 'TEST', nombre: 'Agente', saldo_final: 3,
    devengado_especial: 4.5, disfrutado_especial: 2,
    devengado_normal: 2, disfrutado_normal: 1.5,
    saldo_especial: 2.5, saldo_normal: 0.5, saldo_total: 3,
  }]);
  const chunks = [];
  const response = new Writable({
    write(chunk, _encoding, callback) { chunks.push(chunk); callback(); },
  });
  response.setHeader = () => {};
  let error;
  await controller.exportLedgerSaldosExcel(
    { arsId: 'GRS1', query: { anio: '2027' } },
    response,
    (err) => { error = err; }
  );
  assert.ifError(error);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  const sheet = workbook.getWorksheet('Acumulados');
  assert.equal(sheet.getCell('G1').value, 'Saldo final');
  assert.equal(sheet.getCell('G2').value, 3);
  for (const [col, title, value] of [
    ['H', 'Saldo especial', 2.5], ['I', 'Saldo normal', 0.5],
    ['J', 'Devengados especiales', 4.5], ['K', 'Disfrutados especiales', 2],
    ['L', 'Devengados normales', 2], ['M', 'Disfrutados normales', 1.5],
    ['N', 'Saldo total', 3],
  ]) {
    assert.equal(sheet.getCell(`${col}1`).value, title);
    assert.equal(sheet.getCell(`${col}2`).value, value);
  }
});
