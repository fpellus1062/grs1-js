const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function crearDashboard() {
  class Button {
    constructor(preset) {
      this.preset = preset;
      this.classList = { toggle: (name, active) => { this.active = active; } };
    }
    getAttribute() { return this.preset; }
    setAttribute(name, value) { this[name] = value; }
  }
  const buttons = ['today', '7d', 'all'].map((preset) => new Button(preset));
  function input() {
    return {
      value: '',
      setCustomValidity(message) { this.error = message; },
      reportValidity() { this.reported = true; },
    };
  }
  const inputs = {
    dashDateFrom: input(),
    dashDateTo: input(),
  };
  const app = {
    asignacionesState: {
      cuadranteSeleccionado: { id: 1, fecha_inicio: '2026-09-28', fecha_fin: '2026-11-01' },
    },
  };
  const document = {
    getElementById: (id) => inputs[id] || null,
    querySelectorAll: () => buttons,
  };
  const filename = path.join(__dirname, '..', 'public', 'js', 'dashboard-layout.js');
  const source = fs.readFileSync(filename, 'utf8').replace(
    /\}\)\(\);\s*$/,
    'refreshDashboardFromCurrentFilters = function () { app.refreshes = (app.refreshes || 0) + 1; };' +
    'app.testHooks = { syncDashboardDateRangeInputs, applyDashboardDatePreset, handleDashboardDateChange }; })();'
  );
  const window = { GRS1Dashboard: app, addEventListener() {} };
  vm.runInNewContext(source, {
    window,
    document,
    HTMLElement: Button,
  }, { filename });
  app._dashHeatmapPeriod = { anio: 2026, mes: 10 };
  return { app, buttons, inputs, window };
}

test('el rango inicial selecciona Todo y respeta después la selección del usuario', () => {
  const { app, buttons, inputs } = crearDashboard();
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  assert.equal(inputs.dashDateFrom.value, '2026-09-28');
  assert.equal(inputs.dashDateTo.value, '2026-11-01');
  assert.equal(buttons[2].active, true);
  assert.equal(buttons[2]['aria-pressed'], 'true');

  inputs.dashDateFrom.value = '2026-10-10';
  inputs.dashDateTo.value = '2026-10-12';
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  assert.equal(inputs.dashDateFrom.value, '2026-10-10');
  assert.equal(inputs.dashDateTo.value, '2026-10-12');
  assert.equal(buttons[2].active, true);

  app.testHooks.applyDashboardDatePreset(2026, 10, 'all');
  assert.equal(inputs.dashDateFrom.value, '2026-09-28');
  assert.equal(inputs.dashDateTo.value, '2026-11-01');
  assert.equal(buttons[2].active, true);

  inputs.dashDateFrom.value = '2026-10-10';
  inputs.dashDateTo.value = '2026-10-12';
  app.asignacionesState.cuadranteSeleccionado = {
    id: 2, fecha_inicio: '2026-10-05', fecha_fin: '2026-11-08',
  };
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  assert.equal(inputs.dashDateFrom.value, '2026-10-05');
  assert.equal(inputs.dashDateTo.value, '2026-11-08');
  assert.equal(buttons[2].active, true);

  inputs.dashDateFrom.value = '2026-10-10';
  inputs.dashDateTo.value = '2026-10-12';
  app.asignacionesState.cuadranteSeleccionado = {
    id: 3, fecha_inicio: '2026-10-05', fecha_fin: '2026-11-08',
  };
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  assert.equal(inputs.dashDateFrom.value, '2026-10-05');
  assert.equal(inputs.dashDateTo.value, '2026-11-08');
  assert.equal(buttons[2].active, true);

  app.asignacionesState.cuadranteSeleccionado = null;
  app.testHooks.syncDashboardDateRangeInputs(2026, 12);
  assert.equal(inputs.dashDateFrom.value, '2026-12-01');
  assert.equal(inputs.dashDateTo.value, '2026-12-31');
  assert.equal(buttons[2].active, true);
});

test('1 día y 7d usan la fecha inicial, respetando los límites del cuadrante', () => {
  const { app, buttons, inputs } = crearDashboard();
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  for (const [start, end] of [
    ['2026-09-28', '2026-10-05'],
    ['2026-10-10', '2026-10-17'],
    ['2026-10-30', '2026-11-01'],
    ['2026-11-01', '2026-11-01'],
  ]) {
    inputs.dashDateFrom.value = start;
    app.testHooks.applyDashboardDatePreset(2026, 10, '7d');
    assert.equal(inputs.dashDateFrom.value, start);
    assert.equal(inputs.dashDateTo.value, end);
    assert.equal(buttons[1].active, true);
    assert.equal(buttons[0].active, false);
  }

  inputs.dashDateFrom.value = '2026-10-10';
  app.testHooks.applyDashboardDatePreset(2026, 10, 'today');
  assert.equal(inputs.dashDateFrom.value, '2026-10-10');
  assert.equal(inputs.dashDateTo.value, '2026-10-10');
  assert.equal(buttons[0].active, true);

  app.asignacionesState.cuadranteSeleccionado = {
    id: 2, fecha_inicio: '2026-10-01', fecha_fin: '2026-10-03',
  };
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  app.testHooks.applyDashboardDatePreset(2026, 10, '7d');
  assert.equal(inputs.dashDateFrom.value, '2026-10-01');
  assert.equal(inputs.dashDateTo.value, '2026-10-03');
  assert.equal(buttons[1].active, true);
});

test('editar fechas conserva el filtro y avisa si el rango es inválido', () => {
  const { app, buttons, inputs } = crearDashboard();
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  app.testHooks.applyDashboardDatePreset(2026, 10, '7d');
  inputs.dashDateTo.value = '2026-10-20';
  inputs.dashDateFrom.value = '2026-10-15';
  app.testHooks.handleDashboardDateChange();
  assert.equal(inputs.dashDateTo.value, '2026-10-20');
  assert.equal(app.refreshes, 1);
  assert.equal(buttons[1].active, true);

  inputs.dashDateFrom.value = '2026-10-25';
  app.testHooks.handleDashboardDateChange();
  assert.equal(inputs.dashDateTo.value, '2026-10-20');
  assert.match(inputs.dashDateFrom.error, /posterior/);
  assert.equal(inputs.dashDateFrom.reported, true);
  assert.equal(app.refreshes, 1);
  app.testHooks.syncDashboardDateRangeInputs(2026, 10);
  assert.equal(inputs.dashDateTo.value, '2026-10-20');

  inputs.dashDateTo.value = '2026-10-30';
  app.testHooks.handleDashboardDateChange();
  assert.equal(inputs.dashDateFrom.error, '');
  assert.equal(app.refreshes, 2);
});
