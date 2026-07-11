const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function imbalance(values) {
  const average = mean(values);
  if (average === 0) return 0;
  return Math.max(...values.map((value) => Math.abs(value - average))) / average;
}

export function detectFaults(sample) {
  const alerts = [];
  const currents = [sample.current.a, sample.current.b, sample.current.c];
  const voltages = [sample.voltage.a, sample.voltage.b, sample.voltage.c];
  const averageCurrent = mean(currents);

  if (Math.min(...currents) < sample.ratedCurrent * 0.18 && Math.max(...currents) > sample.ratedCurrent * 0.5) {
    alerts.push(alert('phase_loss', 'critical', 'Possible phase loss', 'One phase current is close to zero.'));
  } else if (averageCurrent > sample.ratedCurrent * 1.35) {
    alerts.push(alert('overcurrent', 'critical', 'Sustained overcurrent', `Average current is ${averageCurrent.toFixed(1)} A.`));
  } else if (imbalance(currents) > 0.15) {
    alerts.push(alert('current_imbalance', 'warning', 'Current imbalance', 'Phase current deviation exceeds 15%.'));
  }

  if (imbalance(voltages) > 0.08) {
    alerts.push(alert('voltage_imbalance', 'warning', 'Voltage imbalance', 'Phase voltage deviation exceeds 8%.'));
  }
  if (sample.temperature > 85) {
    alerts.push(alert('overtemperature', 'critical', 'Motor overheating', `Winding temperature is ${sample.temperature.toFixed(1)} °C.`));
  }
  if (sample.vibration > 4.5) {
    alerts.push(alert('high_vibration', 'warning', 'High vibration', `Vibration is ${sample.vibration.toFixed(2)} mm/s RMS.`));
  }
  return alerts;
}

function alert(code, severity, title, detail) {
  return { code, severity, title, detail };
}
