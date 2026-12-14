(function () {
  const app = window.GRS1Dashboard;
  let request = 0;
  let cacheKey = null;
  let pending = null;
  let data = null;
  let tenant = null;
  let selected = null;
  let charts = [];
  let observer = null;

  function escape(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function disposeCharts() {
    if (observer) observer.disconnect();
    observer = null;
    charts.forEach(function (item) {
      item.chart.dispose();
      if (app._dashCharts && app._dashCharts[item.key] === item.chart) {
        delete app._dashCharts[item.key];
      }
    });
    charts = [];
  }

  function bindControls() {
    const list = document.getElementById('dashCargaPelotones');
    const medida = document.getElementById('dashCargaMedida');
    const todos = document.getElementById('dashCargaTodos');
    const ninguno = document.getElementById('dashCargaNinguno');
    if (!list || !medida || list.dataset.bound) return;
    list.dataset.bound = '1';
    list.addEventListener('change', function (event) {
      if (!event.target.matches('input[type="checkbox"]')) return;
      if (event.target.checked) selected.add(event.target.value);
      else selected.delete(event.target.value);
      render(false);
    });
    medida.addEventListener('change', render);
    todos.addEventListener('click', function () {
      selected = new Set((data && data.pelotones || []).map(function (p) { return p.id; }));
      render();
    });
    ninguno.addEventListener('click', function () {
      selected = new Set();
      render();
    });
  }

  function render(updateList = true) {
    const list = document.getElementById('dashCargaPelotones');
    const summary = document.getElementById('dashCargaPelotonesSummary');
    const status = document.getElementById('dashCargaStatus');
    const matrices = document.getElementById('dashCargaMatrices');
    const leyenda = document.getElementById('dashCargaLeyenda');
    const medida = document.getElementById('dashCargaMedida');
    if (!list || !summary || !status || !matrices || !leyenda || !medida || !data) return;
    const pelotones = data.pelotones.filter(function (p) { return selected.has(p.id); });
    if (updateList !== false) {
      list.innerHTML = data.pelotones.map(function (p) {
        return '<label class="form-check"><input class="form-check-input" type="checkbox" value="' +
          escape(p.id) + '"' + (selected.has(p.id) ? ' checked' : '') +
          '><span class="form-check-label">' + escape(p.nombre) + '</span></label>';
      }).join('');
    }
    summary.textContent = 'Pelotones (' + pelotones.length + '/' + data.pelotones.length + ')';
    disposeCharts();
    matrices.innerHTML = '';
    leyenda.hidden = true;
    if (!data.cuadrantes.length) {
      status.textContent = 'No hay cuadrantes para el año seleccionado.';
      return;
    }
    if (!data.pelotones.length) {
      status.textContent = 'No hay asignaciones definitivas en los cuadrantes de este año.';
      return;
    }
    if (!pelotones.length) {
      status.textContent = 'Selecciona al menos un pelotón.';
      return;
    }
    if (!data.grupos.length) {
      status.textContent = 'No hay servicios en las asignaciones definitivas de este año.';
      return;
    }
    status.textContent = '';
    const media = medida.value === 'media';
    const valueFor = function (c, p, g) {
      const agentes = c.personal[p.id] || 0;
      if (!agentes) return null;
      const total = (c.cargas[p.id] || {})[g.id] || 0;
      return media ? total / agentes : total;
    };
    let max = 0;
    data.cuadrantes.forEach(function (c) {
      pelotones.forEach(function (p) {
        data.grupos.forEach(function (g) {
          max = Math.max(max, valueFor(c, p, g) || 0);
        });
      });
    });
    const format = function (value) {
      return value.toLocaleString('es-ES', { maximumFractionDigits: media ? 2 : 0 });
    };
    leyenda.innerHTML = 'Escala común: 0 <span class="dash-carga-legend"></span> ' +
      escape(format(max)) + ' · Gris: sin agentes asignados';
    leyenda.hidden = false;
    matrices.innerHTML = data.cuadrantes.map(function (c) {
      const description = pelotones.map(function (p) {
        return data.grupos.map(function (g) {
          const value = valueFor(c, p, g);
          return p.nombre + ', ' + g.nombre + ': ' +
            (value === null ? 'sin agentes asignados' : format(value));
        }).join('; ');
      }).join('; ');
      return '<section><h3 class="small fw-semibold mb-0">' + escape(c.nombre) +
        ' <span class="text-muted fw-normal">(' + escape(c.fecha_inicio) + ' – ' +
        escape(c.fecha_fin) + ')</span></h3><div class="dash-carga-matrix">' +
        '<div data-carga-chart role="img" aria-label="' + escape(c.nombre + ': ' + description) +
        '" style="width:100%;min-width:' + Math.max(300, 112 + data.grupos.length * 70) +
        'px;height:' + Math.max(125, 76 + pelotones.length * 22) + 'px"></div></div></section>';
    }).join('');

    const elements = matrices.querySelectorAll('[data-carga-chart]');
    if (!app._dashCharts) app._dashCharts = {};
    data.cuadrantes.forEach(function (c, index) {
      const values = [];
      const missing = [];
      pelotones.forEach(function (p, y) {
        data.grupos.forEach(function (g, x) {
          const value = valueFor(c, p, g);
          if (value === null) {
            missing.push({ value: [x, y, 0] });
          } else {
            values.push({
              value: [x, y, value],
              total: (c.cargas[p.id] || {})[g.id] || 0,
              agentes: c.personal[p.id],
              label: { color: max && value / max > 0.55 ? '#fff' : '#212529' },
            });
          }
        });
      });
      const chart = echarts.init(elements[index], null, { renderer: 'svg' });
      const key = 'chartCargaAnual' + index;
      charts.push({ key: key, chart: chart });
      app._dashCharts[key] = chart;
      chart.setOption({
        animation: false,
        grid: { left: 108, right: 8, top: 58, bottom: 8 },
        xAxis: {
          type: 'category', position: 'top',
          data: data.grupos.map(function (g) { return g.nombre; }),
          axisTick: { show: false },
          axisLabel: { interval: 0, rotate: 35, fontSize: 9, width: 75, overflow: 'truncate' },
        },
        yAxis: {
          type: 'category', inverse: true,
          data: pelotones.map(function (p) { return p.nombre; }),
          axisTick: { show: false },
          axisLabel: { fontSize: 10, width: 95, overflow: 'truncate' },
        },
        visualMap: {
          show: false, min: 0, max: max || 1, dimension: 2, seriesIndex: 0,
          inRange: { color: ['#eef7ff', '#0b5394'] },
        },
        tooltip: {
          trigger: 'item',
          formatter: function (params) {
            const v = params.value;
            const label = escape(pelotones[v[1]].nombre) + ' · ' + escape(data.grupos[v[0]].nombre);
            if (params.seriesIndex === 1) return label + '<br>Sin agentes asignados';
            const item = params.data;
            return label + '<br>' + item.total + ' servicios / ' + item.agentes +
              ' agentes asignados = ' +
              escape((item.total / item.agentes).toLocaleString('es-ES', { maximumFractionDigits: 2 })) +
              ' por agente';
          },
        },
        series: [
          {
            type: 'heatmap', data: values,
            itemStyle: { borderWidth: 1, borderColor: '#fff' },
            label: { show: true, fontSize: 10, formatter: function (params) { return format(params.value[2]); } },
          },
          {
            type: 'heatmap', data: missing,
            itemStyle: { color: '#e9ecef', borderWidth: 1, borderColor: '#fff' },
            label: { show: true, fontSize: 10, color: '#495057', formatter: '—' },
          },
        ],
      });
    });
    if (typeof window.ResizeObserver === 'function') {
      observer = new window.ResizeObserver(function (entries) {
        if (!entries[0].contentRect.width) return;
        charts.forEach(function (item) { item.chart.resize(); });
      });
      observer.observe(matrices);
    }
  }

  app.invalidateDashboardCargaAnual = function () {
    request++;
    cacheKey = null;
    pending = null;
    data = null;
    disposeCharts();
  };

  app.refreshDashboardCargaAnual = async function (anio) {
    const status = document.getElementById('dashCargaStatus');
    if (!status) return;
    bindControls();
    const ars = String(app.globalState.activeArsId || '');
    if (tenant !== ars) {
      tenant = ars;
      selected = null;
    }
    const id = ++request;
    data = null;
    disposeCharts();
    document.getElementById('dashCargaMatrices').innerHTML = '';
    document.getElementById('dashCargaPelotones').innerHTML = '';
    document.getElementById('dashCargaPelotonesSummary').textContent = 'Pelotones';
    document.getElementById('dashCargaLeyenda').hidden = true;
    status.textContent = anio ? 'Cargando carga anual...' : 'No hay cuadrantes para el año seleccionado.';
    if (!anio) return;
    const key = ars + '|' + anio;
    try {
      if (cacheKey !== key || !pending) {
        cacheKey = key;
        pending = fetch('/api/asignaciones/stats/carga-anual?anio=' + encodeURIComponent(anio), {
          headers: typeof app.getHeaders === 'function' ? app.getHeaders(false) :
            { Authorization: 'Bearer ' + app.globalState.token },
          cache: 'no-store',
        }).then(async function (response) {
          const json = await response.json();
          if (!response.ok) throw new Error(json.error || json.message || 'Error al cargar la distribución anual');
          if (!Array.isArray(json.cuadrantes) || !Array.isArray(json.pelotones) || !Array.isArray(json.grupos)) {
            throw new Error('Respuesta de carga anual no válida');
          }
          return json;
        });
      }
      const result = await pending;
      if (id !== request) return;
      data = result;
      if (!selected) selected = new Set(data.pelotones.map(function (p) { return p.id; }));
      render();
    } catch (error) {
      if (id !== request) return;
      pending = null;
      status.textContent = 'No se pudo cargar la distribución anual: ' + error.message;
      console.error('[Dashboard] Error cargando distribución anual:', error);
    }
  };
})();
