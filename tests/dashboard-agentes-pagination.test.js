const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('redibuja la tabla después de cambiar el tamaño de página, no al cambiar de página', () => {
  const app = { agentesState: {}, globalState: {} };
  class Tabulator {
    constructor() {
      this.handlers = {};
      this.redraws = [];
    }
    on(event, handler) { this.handlers[event] = handler; }
    redraw(force) { this.redraws.push(force); }
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-agentes.js'), 'utf8')
    .replace(/\}\)\(\);\s*$/, 'app.testEnsureTable = ensureTable; })();');
  vm.runInNewContext(source, {
    window: { GRS1Dashboard: app, GRS1Utils: {} },
    document: {},
    Tabulator,
  });
  const table = app.testEnsureTable();
  table.handlers.pageLoaded();
  assert.equal(table.redraws.length, 0);

  table.handlers.pageSizeChanged(true);
  assert.equal(table.redraws.length, 0);
  table.handlers.pageLoaded();
  assert.deepEqual(table.redraws, [true]);

  table.handlers.pageLoaded();
  assert.deepEqual(table.redraws, [true]);
  table.handlers.pageSizeChanged(25);
  table.handlers.pageLoaded();
  assert.deepEqual(table.redraws, [true, true]);
});
