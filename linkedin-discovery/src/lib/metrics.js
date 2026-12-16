const DEFAULT_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120];

function labelKey(labels) {
  return Object.keys(labels)
    .sort()
    .map((key) => `${key}=${labels[key]}`)
    .join(',');
}

function labelText(labels) {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return '';
  return `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`;
}

function escapeLabel(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

export class Metrics {
  constructor({ buckets = DEFAULT_BUCKETS } = {}) {
    this.buckets = buckets;
    this.counters = new Map();
    this.gauges = new Map();
    this.histograms = new Map();
    this.startedAt = Date.now();
  }

  counter(name, labels = {}, value = 1) {
    const key = `${name}\u0000${labelKey(labels)}`;
    const entry = this.counters.get(key) ?? { name, labels, value: 0 };
    entry.value += number(value);
    this.counters.set(key, entry);
  }

  gauge(name, labels = {}, value = 0) {
    const key = `${name}\u0000${labelKey(labels)}`;
    this.gauges.set(key, { name, labels, value: number(value) });
  }

  observe(name, value, labels = {}) {
    const key = `${name}\u0000${labelKey(labels)}`;
    const entry =
      this.histograms.get(key) ??
      { name, labels, counts: new Array(this.buckets.length).fill(0), sum: 0, count: 0 };
    const observed = Math.max(0, number(value));
    for (let i = 0; i < this.buckets.length; i += 1) {
      if (observed <= this.buckets[i]) entry.counts[i] += 1;
    }
    entry.sum += observed;
    entry.count += 1;
    this.histograms.set(key, entry);
  }

  render() {
    const lines = [];
    for (const entry of this.counters.values()) {
      lines.push(`${entry.name}${labelText(entry.labels)} ${entry.value}`);
    }
    for (const entry of this.gauges.values()) {
      lines.push(`${entry.name}${labelText(entry.labels)} ${entry.value}`);
    }
    for (const entry of this.histograms.values()) {
      for (let i = 0; i < this.buckets.length; i += 1) {
        lines.push(
          `${entry.name}_bucket${labelText({ ...entry.labels, le: String(this.buckets[i]) })} ${entry.counts[i]}`
        );
      }
      lines.push(`${entry.name}_bucket${labelText({ ...entry.labels, le: '+Inf' })} ${entry.count}`);
      lines.push(`${entry.name}_sum${labelText(entry.labels)} ${entry.sum}`);
      lines.push(`${entry.name}_count${labelText(entry.labels)} ${entry.count}`);
    }

    lines.push(`edxso_process_uptime_seconds ${(Date.now() - this.startedAt) / 1000}`);
    lines.push(`edxso_process_resident_memory_bytes ${process.memoryUsage().rss}`);
    lines.push(`edxso_nodejs_version_info{version="${escapeLabel(process.version)}"} 1`);
    return `${lines.join('\n')}\n`;
  }
}
