const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const db = require('../src/config/db');
const service = require('../src/services/asignaciones-reglas.service');
const { importarMovimientosLedgerCsvSchema } = require('../src/validators/asignaciones-reglas.validator');

function cargarParser() {
  const app = {};
  const file = path.join(__dirname, '..', 'public', 'js', 'dashboard-ledger.js');
  const source = fs.readFileSync(file, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'app.testParseCsv = parseMovimientosImportCsv; })();'
  );
  vm.runInNewContext(source, { window: { GRS1Dashboard: app } });
  return app.testParseCsv;
}

test('CSV requiere tipo y días positivos y admite fechas, mayúsculas y decimales', () => {
  const parse = cargarParser();
  const rows = parse(
    'Fecha;TIP;Tipo;Días;Observaciones\n' +
    '15/01/2027;a14559i; DEVENGO ;2;Inicio\n' +
    '2027-01-20;B32399W;Descanso;1,5;Ajuste'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { line: 2, fecha: '2027-01-15', tip: 'A14559I', tipo_movimiento: 'devengo', dias: 2, observaciones: 'Inicio' },
    { line: 3, fecha: '2027-01-20', tip: 'B32399W', tipo_movimiento: 'descanso', dias: 1.5, observaciones: 'Ajuste' },
  ]);
  assert.throws(() => parse('Fecha;TIP;Dias\n2027-01-01;A;1'), /Tipo/);
  for (const tipo of ['', 'Disfrute', 'otro']) {
    assert.throws(() => parse(`Fecha;TIP;Tipo;Dias\n2027-01-01;A;${tipo};1`), /Línea 2: Tipo/);
  }
  for (const dias of ['0', '-1', '0,001']) {
    assert.throws(() => parse(`Fecha;TIP;Tipo;Dias\n2027-01-01;A;Devengo;${dias}`), /Línea 2: Días/);
  }
  assert.equal(parse('Fecha,TIP,Tipo,Dias\n2027-01-01,A,Descanso,1')[0].tipo_movimiento, 'descanso');
  const bolsas = parse(
    'Fecha;TIP;Tipo;Dias;Bolsa\n' +
    '2027-01-01;A;Devengo;1;Especial\n' +
    '2027-01-02;A;Descanso;0,5;normal'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(bolsas.map((item) => item.bolsa))), [
    'especial',
    'normal',
  ]);
  assert.throws(
    () => parse('Fecha;TIP;Tipo;Dias;Bolsa\n2027-01-01;A;Devengo;1;otra'),
    /Línea 2: Bolsa/
  );
});

test('la API exige tipo y una cantidad positiva, sin admitir el formato anterior', () => {
  const body = {
    file_name: 'movimientos.csv', file_size: 100,
    items: [{ fecha: '2027-01-15', tip: 'A', tipo_movimiento: 'descanso', dias: 2, bolsa: 'especial' }],
  };
  assert.equal(importarMovimientosLedgerCsvSchema.validate(body).error, undefined);
  for (const item of [
    { fecha: '2027-01-15', tip: 'A', dias: -2 },
    { fecha: '2027-01-15', tip: 'A', tipo_movimiento: 'descanso', dias: -2 },
    { fecha: '2027-01-15', tip: 'A', tipo_movimiento: 'disfrute', dias: 2 },
    { fecha: '2027-01-15', tip: 'A', tipo_movimiento: 'descanso', dias: 2, bolsa: 'otra' },
  ]) {
    assert.ok(importarMovimientosLedgerCsvSchema.validate({ ...body, items: [item] }).error);
  }
});

test('la importación registra cada movimiento en su bolsa y revierte filas inválidas', async (t) => {
  const inserts = [];
  const commands = [];
  const client = {
    release() {},
    async query(sql, params = []) {
      commands.push(sql);
      if (sql.includes('information_schema.columns')) return { rows: [] };
      if (sql.includes('SELECT id, tip, empleo_id')) return { rows: [{ id: 1, tip: 'A', empleo_id: 'GC' }] };
      if (sql.includes('AS saldo')) return { rows: [{ saldo: 4 }] };
      if (sql.includes('AS saldo_inicial')) return { rows: [{ saldo_inicial: 0 }] };
      if (sql.includes('AS total_devengado')) return { rows: [{ total_devengado: 2, total_disfrutado: 1 }] };
      if (sql.includes('INSERT INTO asignaciones_ledger_movimientos')) {
        inserts.push(params);
        return { rows: [{ id: inserts.length }] };
      }
      return { rows: [] };
    },
  };
  t.mock.method(db, 'connect', async () => client);
  const base = { fecha: '2027-01-15', tip: 'A', dias: 2, observaciones: 'Prueba' };
  const result = await service.importarMovimientosLedgerCsv({
    items: [
      { ...base, tipo_movimiento: 'devengo' },
      { ...base, tipo_movimiento: 'descanso', dias: 1.5 },
      { ...base, tipo_movimiento: 'devengo', dias: 0.5, bolsa: 'especial' },
    ],
  }, { id: 9 }, 'GRS1');
  assert.equal(result.count, 3);
  assert.deepEqual(inserts.map((p) => p.slice(8, 13)), [
    ['devengo', 1, 2, 4, 6],
    ['descanso', -1, 1.5, 4, 2.5],
    ['devengo', 1, 0.5, 4, 4.5],
  ]);
  assert.deepEqual(inserts.map((params) => params[15]), ['normal', 'normal', 'especial']);
  assert.ok(commands.includes('COMMIT'));

  commands.length = 0;
  await assert.rejects(service.importarMovimientosLedgerCsv({
    items: [
      { ...base, tipo_movimiento: 'devengo' },
      { ...base, tipo_movimiento: 'descanso', dias: -1 },
    ],
  }, { id: 9 }, 'GRS1'), /Días debe ser mayor que 0/);
  assert.ok(commands.includes('ROLLBACK'));
  assert.ok(!commands.includes('COMMIT'));
});
