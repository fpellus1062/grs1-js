const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const base = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'grs1-backup-test-'));
process.env.BACKUP_BASE_DIR = base;
const db = require('../src/config/db');
const backup = require('../src/services/backup.service');

test.after(async () => {
  await db.end();
  await fs.rm(base, { recursive: true, force: true });
});

test('el catálogo describe las fechas individuales y la fecha heredada', () => {
  const trabajo = backup.getCatalog().trabajo;
  const periodos = trabajo.find((entry) => entry.key === 'agentes_requisitos_periodos');
  assert.match(periodos.criterio, /created_at o updated_at/);
  assert.match(periodos.criterio, /solo fecha local de Madrid/);
  assert.match(periodos.hijos[0].criterio, /created_at/);
  const servicios = trabajo.find((entry) => entry.key === 'asignaciones').hijos[0];
  assert.match(servicios.criterio, /fecha de Asignaciones validadas/);
  const dias = trabajo.find((entry) => entry.key === 'cuadrantes_planificacion').hijos[0];
  assert.match(dias.criterio, /Fecha del registro: fecha/);
});

test('la página muestra el criterio de cada tabla y sus tablas relacionadas', async () => {
  const containers = {
    bkTablasContainer: { innerHTML: '' },
    bkCatalogosContainer: { innerHTML: '' },
  };
  const app = { globalState: {}, escapeHtml: String };
  const document = {
    getElementById: (id) => containers[id] || null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'js', 'dashboard-backups.js'), 'utf8');
  vm.runInNewContext(script, {
    window: { GRS1Dashboard: app },
    document,
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, data: backup.getCatalog() }) }),
  });
  await app.initializeBackups();
  assert.match(containers.bkTablasContainer.innerHTML, /created_at o updated_at/);
  assert.match(containers.bkTablasContainer.innerHTML, /Sin fecha propia: fecha de Asignaciones validadas/);
  assert.match(containers.bkTablasContainer.innerHTML, /Días del cuadrante: Fecha del registro: fecha/);
  assert.match(containers.bkCatalogosContainer.innerHTML, /Copia completa; sin filtro de fechas/);
});

test('exporta e importa por fechas propias incluyendo padres, y protege hijos no exportados', async (t) => {
  const periodos = [
    { id: 1, created_at: '2025-01-01T10:00:00Z', updated_at: '2025-01-01T10:00:00Z' },
    { id: 2, created_at: '2025-01-01T10:00:00Z', updated_at: '2026-12-10T12:00:00Z' },
  ];
  const ejecuciones = [
    { id: 10, periodo_id: 1, created_at: '2026-12-10T22:59:59Z' },
    { id: 11, periodo_id: 2, created_at: '2025-01-01T10:00:00Z' },
  ];
  const consultas = [];
  t.mock.method(db, 'query', async (sql, params) => {
    consultas.push({ sql, params });
    if (sql.includes('FROM "agentes_requisitos_periodos"')) return { rows: periodos };
    if (sql.includes('FROM "agentes_requisitos_ejecuciones"')) return { rows: ejecuciones };
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const exported = await backup.exportar({
    desde: '2025-01-01', hasta: '2026-12-10',
    tablasTrabajo: ['agentes_requisitos_periodos'], carpeta: 'test',
  });
  assert.match(consultas[0].sql, /"created_at".*OR.*"updated_at".*OR EXISTS/s);
  assert.match(consultas[1].sql, /AT TIME ZONE 'Europe\/Madrid'/);
  assert.deepEqual(consultas[1].params.slice(1), ['2025-01-01', '2026-12-10']);

  const insertadas = [];
  const client = {
    async query(sql, params) {
      if (sql.startsWith('INSERT INTO')) {
        insertadas.push({ sql, params });
        return { rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  t.mock.method(db, 'connect', async () => client);
  const imported = await backup.importar({
    rutaRelativa: exported.rutaRelativa,
    tablas: ['agentes_requisitos_periodos'],
    desde: '2026-12-10', hasta: '2026-12-10',
  });
  assert.equal(imported.resumen.trabajo[0].total, 2);
  assert.equal(imported.resumen.trabajo[0].hijos[0].total, 1);
  assert.equal(insertadas.length, 3);
  assert.equal(insertadas[2].params[0], 10);

  const operaciones = [];
  client.query = async (sql) => {
    operaciones.push(sql);
    return { rows: sql.startsWith('SELECT 1 FROM') ? [{ '?column?': 1 }] : [], rowCount: 0 };
  };
  await assert.rejects(
    backup.eliminarExportado({ rutaRelativa: exported.rutaRelativa, tablas: ['agentes_requisitos_periodos'] }),
    /registros relacionados no incluidos/
  );
  assert.ok(operaciones.includes('ROLLBACK'));
  assert.equal(operaciones.some((sql) => sql.startsWith('DELETE')), false);
});

test('importa servicios sin fecha propia según la fecha de su asignación', async (t) => {
  const rows = {
    asignaciones: [
      { id: 1, fecha: '2026-12-10', created_at: '2025-01-01T00:00:00Z' },
      { id: 2, fecha: '2025-01-01', created_at: '2026-12-10T00:00:00Z' },
    ],
    asignaciones_servicios: [
      { id: 11, asignacion_id: 1 },
      { id: 12, asignacion_id: 2 },
    ],
  };
  t.mock.method(db, 'query', async (sql) => {
    if (sql.includes('FROM "asignaciones" bk0')) {
      assert.match(sql, /bkp\."fecha" BETWEEN/);
      return { rows: rows.asignaciones };
    }
    if (sql.includes('FROM "asignaciones_servicios" bk0')) return { rows: rows.asignaciones_servicios };
    throw new Error(`Consulta inesperada: ${sql}`);
  });
  const exported = await backup.exportar({
    desde: '2025-01-01', hasta: '2026-12-10', tablasTrabajo: ['asignaciones'], carpeta: 'servicios',
  });
  const inserted = [];
  t.mock.method(db, 'connect', async () => ({
    async query(sql, params) {
      if (sql.startsWith('INSERT INTO')) inserted.push({ sql, params });
      return { rows: [], rowCount: sql.startsWith('INSERT INTO') ? 1 : 0 };
    },
    release() {},
  }));
  const result = await backup.importar({
    rutaRelativa: exported.rutaRelativa, tablas: ['asignaciones'],
    desde: '2026-12-10', hasta: '2026-12-10',
  });
  assert.equal(result.resumen.trabajo[0].total, 2);
  assert.equal(result.resumen.trabajo[0].hijos[0].total, 1);
  assert.equal(inserted[2].params[0], 11);
});

test('importa por día local de Madrid, incluidos los cambios de horario', async (t) => {
  const rows = [
    { id: 1, created_at: '2026-12-09T22:59:59Z' },
    { id: 2, created_at: '2026-12-09T23:00:00Z' },
    { id: 3, created_at: '2026-12-10T22:59:59Z' },
    { id: 4, created_at: '2026-12-10T23:00:00Z' },
    { id: 5, created_at: '2026-03-28T22:59:59Z' },
    { id: 6, created_at: '2026-03-28T23:00:00Z' },
    { id: 7, created_at: '2026-03-29T21:59:59Z' },
    { id: 8, created_at: '2026-03-29T22:00:00Z' },
  ];
  t.mock.method(db, 'query', async () => ({ rows }));
  const exported = await backup.exportar({
    desde: '2026-03-28', hasta: '2026-12-11',
    tablasTrabajo: ['audit_login'], carpeta: 'zonas',
  });
  const inserted = [];
  t.mock.method(db, 'connect', async () => ({
    async query(sql, params) {
      if (sql.startsWith('INSERT INTO')) inserted.push(params[0]);
      return { rows: [], rowCount: sql.startsWith('INSERT INTO') ? 1 : 0 };
    },
    release() {},
  }));
  for (const [dia, esperados] of [
    ['2026-12-10', [2, 3]],
    ['2026-03-29', [6, 7]],
  ]) {
    inserted.length = 0;
    await backup.importar({
      rutaRelativa: exported.rutaRelativa, tablas: ['audit_login'], desde: dia, hasta: dia,
    });
    assert.deepEqual(inserted, esperados);
  }
});
