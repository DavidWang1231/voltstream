const state = { devices: new Map(), selected: 'motor-001', history: [], alerts: [], metrics: null, search: '' };
const elements = Object.fromEntries(['connection-dot','connection-label','mqtt-dot','mqtt-label','last-update','metric-total','metric-healthy','metric-warning','metric-critical','metric-offline','metric-load','metric-latency','metric-throughput','diagnostics-status','api-security-status','operator-access','operator-token','save-operator-token','operator-token-status','diag-broker','diag-received','diag-batches','diag-stored','diag-clients','diag-rate','diag-p50','diag-p95','diag-p99','diag-unacknowledged','diag-uptime','device-rows','detail-title','detail-status','phase-grid','trend-chart','search','fault-type','inject-fault','stop-fault','fault-feedback','alerts'].map((id) => [id, document.getElementById(id)]));

async function bootstrap() {
  const [fleet, alerts, metrics] = await Promise.all([getJson('/api/devices'), getJson('/api/alerts'), getJson('/api/metrics')]);
  updateDevices(fleet.devices);
  state.alerts = alerts.alerts;
  state.metrics = metrics;
  await selectDevice(state.selected);
  render();
  connectStream();
}

function connectStream() {
  const stream = new EventSource('/api/events');
  stream.addEventListener('open', () => setConnection(true));
  stream.addEventListener('error', () => setConnection(false));
  stream.addEventListener('telemetry', (event) => {
    const message = JSON.parse(event.data);
    updateDevices(message.devices);
    state.metrics = message.metrics;
    const selected = state.devices.get(state.selected);
    if (selected) {
      state.history.push(selected);
      state.history = state.history.slice(-60);
    }
    render();
  });
  stream.addEventListener('alert-acknowledged', (event) => {
    const { alert } = JSON.parse(event.data);
    applyAlertUpdate(alert);
    renderAlerts();
    renderDiagnostics();
  });
}

function updateDevices(devices) {
  for (const device of devices) state.devices.set(device.deviceId, device);
}

async function selectDevice(deviceId) {
  state.selected = deviceId;
  const result = await getJson(`/api/devices/${encodeURIComponent(deviceId)}/history?limit=60`);
  state.history = result.samples;
  render();
}

function render() {
  const devices = [...state.devices.values()];
  const counts = { healthy: 0, warning: 0, critical: 0, offline: 0 };
  for (const device of devices) counts[device.status]++;
  elements['metric-total'].textContent = devices.length;
  for (const status of Object.keys(counts)) elements[`metric-${status}`].textContent = counts[status];
  elements['metric-load'].textContent = `${Math.round(devices.reduce((sum, item) => sum + item.activePowerKw, 0))} kW`;
  if (state.metrics) {
    elements['metric-latency'].textContent = `${state.metrics.batchLatencyMs?.p95 ?? 0} ms`;
    elements['metric-throughput'].textContent = `${state.metrics.sampleRate ?? 0} samples/s · ${state.metrics.telemetryRows ?? 0} stored`;
    const subscriber = state.metrics.mqtt?.subscriber;
    const publisher = state.metrics.mqtt?.publisher;
    const publisherReady = publisher?.external || publisher?.connected;
    const mqttConnected = state.metrics.transportMode === 'mqtt' && subscriber?.connected && publisherReady;
    elements['mqtt-dot'].className = `dot ${mqttConnected ? 'live' : 'offline'}`;
    elements['mqtt-label'].textContent = mqttConnected
      ? `MQTT ${state.metrics.mqtt?.encryption?.tls ? 'TLS secured' : state.metrics.mqtt?.authentication?.enabled ? 'authenticated' : 'connected'} · ${subscriber.received} received`
      : state.metrics.transportMode === 'direct' ? 'Direct transport' : 'MQTT reconnecting';
    renderDiagnostics();
  }
  if (devices[0]) elements['last-update'].textContent = new Date(devices[0].timestamp).toLocaleTimeString();
  renderRows(devices);
  renderDetail(state.devices.get(state.selected));
  drawChart();
  renderAlerts();
}

function renderRows(devices) {
  const filtered = devices.filter((item) => item.deviceId.includes(state.search)).sort((a, b) => severity(b.status) - severity(a.status) || a.deviceId.localeCompare(b.deviceId));
  elements['device-rows'].innerHTML = filtered.map((device) => {
    const average = (device.current.a + device.current.b + device.current.c) / 3;
    return `<tr data-id="${device.deviceId}" class="${device.deviceId === state.selected ? 'selected' : ''}">
      <td><strong>${device.deviceId}</strong></td><td><span class="status ${device.status}">${device.status}</span></td>
      <td>${average.toFixed(1)} A</td><td>${device.temperature.toFixed(1)} °C</td><td>${device.vibration.toFixed(2)} mm/s</td><td>${device.activePowerKw.toFixed(1)} kW</td></tr>`;
  }).join('');
}

function renderDetail(device) {
  if (!device) return;
  elements['detail-title'].textContent = device.deviceId;
  elements['detail-status'].textContent = device.status;
  elements['detail-status'].className = `status ${device.status}`;
  elements['stop-fault'].disabled = !device.injectedFault;
  elements['phase-grid'].innerHTML = ['a','b','c'].map((phase) => `<div><span>Phase ${phase.toUpperCase()}</span><strong>${device.current[phase].toFixed(1)} A</strong><small>${device.voltage[phase].toFixed(1)} V</small></div>`).join('');
}

function drawChart() {
  const canvas = elements['trend-chart'];
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(300, rect.width * dpr); canvas.height = 190 * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  const width = canvas.width / dpr, height = 190, pad = { l: 36, r: 12, t: 18, b: 24 };
  ctx.clearRect(0, 0, width, height); ctx.font = '10px system-ui'; ctx.fillStyle = '#7b857f';
  ctx.fillText('CURRENT (A)', pad.l, 11); ctx.fillText('TEMP. (°C)', width - 78, 11);
  ctx.strokeStyle = '#e7ece8'; ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) { const y = pad.t + i * (height-pad.t-pad.b)/3; ctx.beginPath(); ctx.moveTo(pad.l,y); ctx.lineTo(width-pad.r,y); ctx.stroke(); }
  if (state.history.length < 2) return;
  const averageCurrent = (item) => (item.current.a + item.current.b + item.current.c) / 3;
  line(ctx, state.history.map(averageCurrent), '#236646', 0, 40, width, height, pad);
  line(ctx, state.history.map((item) => item.temperature), '#c37b21', 30, 110, width, height, pad);
}

function line(ctx, values, color, min, max, width, height, pad) {
  ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 2;
  values.forEach((value, index) => {
    const x = pad.l + index / Math.max(values.length - 1, 1) * (width - pad.l - pad.r);
    const y = pad.t + (1 - Math.max(0, Math.min(1, (value-min)/(max-min)))) * (height-pad.t-pad.b);
    index ? ctx.lineTo(x,y) : ctx.moveTo(x,y);
  }); ctx.stroke();
}

function renderAlerts() {
  if (!state.alerts.length) {
    elements.alerts.innerHTML = '<p class="empty">No alerts. Fleet is operating normally.</p>';
    return;
  }
  elements.alerts.innerHTML = state.alerts.slice(0, 9).map((item) => `<article class="alert ${escapeHtml(item.severity)} ${item.acknowledged ? 'acknowledged' : ''}">
    <div class="alert-title"><strong>${escapeHtml(item.deviceId)} · ${escapeHtml(item.title)}</strong><span>${item.acknowledged ? 'Acknowledged' : 'Action needed'}</span></div>
    <p>${escapeHtml(item.detail)}</p>
    <div class="alert-footer"><time>${new Date(item.timestamp).toLocaleTimeString()}</time>${item.acknowledged
      ? `<small>Confirmed by ${escapeHtml(item.acknowledgedBy ?? 'operator')} · ${new Date(item.acknowledgedAt).toLocaleTimeString()}</small>`
      : `<button class="ack-button" data-ack-id="${escapeHtml(item.id)}">Acknowledge</button>`}</div>
  </article>`).join('');
}

function renderDiagnostics() {
  const metrics = state.metrics;
  if (!metrics) return;
  const subscriber = metrics.mqtt?.subscriber;
  const publisher = metrics.mqtt?.publisher;
  const mqttHealthy = metrics.transportMode === 'direct' || (subscriber?.connected && publisher?.connected);
  elements['diagnostics-status'].className = `diagnostics-status ${mqttHealthy ? 'healthy' : 'degraded'}`;
  elements['diagnostics-status'].innerHTML = `<i></i>${mqttHealthy ? 'All pipeline stages operational' : 'Transport connection degraded'}`;
  elements['diag-broker'].textContent = metrics.transportMode === 'direct'
    ? 'Direct mode' : mqttHealthy
      ? `${metrics.mqtt?.encryption?.tls ? 'TLS secured' : metrics.mqtt?.authentication?.enabled ? 'Authenticated' : 'Connected'} · ${metrics.mqtt?.url ?? 'broker'}`
      : 'Reconnecting';
  elements['api-security-status'].className = `security-chip ${metrics.api?.writeProtectionEnabled ? 'protected' : 'open'}`;
  elements['api-security-status'].textContent = metrics.api?.writeProtectionEnabled ? 'API writes protected' : 'API writes open';
  elements['operator-access'].hidden = !metrics.api?.writeProtectionEnabled;
  if (metrics.api?.writeProtectionEnabled && storedOperatorToken()) {
    elements['operator-token-status'].textContent = 'Token saved for this tab';
  }
  elements['diag-received'].textContent = `${subscriber?.received ?? metrics.samplesProcessed ?? 0} received`;
  elements['diag-batches'].textContent = `${metrics.batchesProcessed ?? 0} batches checked`;
  elements['diag-stored'].textContent = `${metrics.telemetryRows ?? 0} rows stored`;
  elements['diag-clients'].textContent = `${metrics.streamClients ?? 0} SSE client${metrics.streamClients === 1 ? '' : 's'}`;
  elements['diag-rate'].textContent = `${metrics.sampleRate ?? 0} samples/s`;
  elements['diag-p50'].textContent = `${metrics.batchLatencyMs?.p50 ?? 0} ms`;
  elements['diag-p95'].textContent = `${metrics.batchLatencyMs?.p95 ?? 0} ms`;
  elements['diag-p99'].textContent = `${metrics.batchLatencyMs?.p99 ?? 0} ms`;
  elements['diag-unacknowledged'].textContent = `${metrics.unacknowledgedAlerts ?? 0} alerts`;
  elements['diag-uptime'].textContent = formatDuration(metrics.uptimeSeconds ?? 0);
}

function setConnection(connected) {
  elements['connection-dot'].className = `dot ${connected ? 'live' : 'offline'}`;
  elements['connection-label'].textContent = connected ? 'Dashboard live' : 'Dashboard reconnecting';
}

async function injectFault() {
  elements['inject-fault'].disabled = true;
  try {
    const type = elements['fault-type'].value;
    await operatorJson('/api/faults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId: state.selected, type, durationSeconds: 30 }) });
    const device = state.devices.get(state.selected);
    if (device) device.injectedFault = type;
    renderDetail(device);
    elements['fault-feedback'].textContent = `${type.replaceAll('_',' ')} injected into ${state.selected}.`;
    setTimeout(async () => { const result = await getJson('/api/alerts'); state.alerts = result.alerts; renderAlerts(); }, 1300);
  } catch (error) { elements['fault-feedback'].textContent = error.message; }
  finally { elements['inject-fault'].disabled = false; }
}

async function stopFault() {
  elements['stop-fault'].disabled = true;
  try {
    const result = await operatorJson(`/api/faults/${encodeURIComponent(state.selected)}`, { method: 'DELETE' });
    elements['fault-feedback'].textContent = result.cleared
      ? `Fault stopped on ${state.selected}; recovery will appear within one second.`
      : `${state.selected} has no active injected fault.`;
  } catch (error) { elements['fault-feedback'].textContent = error.message; }
}

async function acknowledgeAlert(alertId, button) {
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    const { alert } = await operatorJson(`/api/alerts/${encodeURIComponent(alertId)}/acknowledgement`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acknowledgedBy: 'dashboard operator' }),
    });
    applyAlertUpdate(alert);
    renderAlerts();
    renderDiagnostics();
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Retry acknowledge';
    elements['fault-feedback'].textContent = error.message;
  }
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error ?? `Request failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function operatorJson(url, options = {}) {
  if (!state.metrics?.api?.writeProtectionEnabled) return getJson(url, options);
  const token = storedOperatorToken();
  if (!token) throw new Error('Enter the operator token in System Diagnostics first.');
  try {
    return await getJson(url, {
      ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error.status === 401) {
      sessionStorage.removeItem('voltstream.operatorToken');
      elements['operator-token-status'].textContent = 'Token rejected — enter the correct token';
      throw new Error('Operator token rejected. Try the action again to enter a new token.');
    }
    throw error;
  }
}

function storedOperatorToken() {
  return sessionStorage.getItem('voltstream.operatorToken');
}

function saveOperatorToken() {
  const token = elements['operator-token'].value.trim();
  if (!token) {
    elements['operator-token-status'].textContent = 'Enter a token first';
    return;
  }
  sessionStorage.setItem('voltstream.operatorToken', token);
  elements['operator-token'].value = '';
  elements['operator-token-status'].textContent = 'Token saved for this tab';
}

function severity(status) { return { healthy: 0, warning: 1, critical: 2, offline: 3 }[status] ?? 0; }
function formatDuration(seconds) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character]);
}
function applyAlertUpdate(alert) {
  const index = state.alerts.findIndex((item) => item.id === alert.id);
  const transitioned = index !== -1 && !state.alerts[index].acknowledged && alert.acknowledged;
  if (index !== -1) state.alerts[index] = alert;
  if (transitioned && state.metrics) {
    state.metrics.unacknowledgedAlerts = Math.max(0, (state.metrics.unacknowledgedAlerts ?? 1) - 1);
  }
}
elements['device-rows'].addEventListener('click', (event) => { const row = event.target.closest('tr[data-id]'); if (row) selectDevice(row.dataset.id); });
elements.search.addEventListener('input', (event) => { state.search = event.target.value.trim().toLowerCase(); renderRows([...state.devices.values()]); });
elements['inject-fault'].addEventListener('click', injectFault);
elements['stop-fault'].addEventListener('click', stopFault);
elements['save-operator-token'].addEventListener('click', saveOperatorToken);
elements['operator-token'].addEventListener('keydown', (event) => {
  if (event.key === 'Enter') saveOperatorToken();
});
elements.alerts.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-ack-id]');
  if (button) acknowledgeAlert(button.dataset.ackId, button);
});
window.addEventListener('resize', drawChart);
bootstrap().catch((error) => { setConnection(false); elements['connection-label'].textContent = error.message; });
