const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

type LabelKey = ReadonlyArray<readonly [string, string]>;

function formatNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  return String(value);
}

function escapeLabel(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');
}

function renderLabels(key: LabelKey): string {
  if (key.length === 0) return '';
  return `{${key.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(',')}}`;
}

function mergeBucketLabel(labels: string, le: string): string {
  const extra = `le="${le}"`;
  if (labels === '') return `{${extra}}`;
  return `${labels.slice(0, -1)},${extra}}`;
}

abstract class Metric {
  abstract readonly metricType: string;
  protected readonly labelNames: readonly string[];

  constructor(
    readonly name: string,
    readonly documentation: string,
    labelNames: readonly string[] = [],
  ) {
    this.labelNames = labelNames;
  }

  protected key(labels: Record<string, unknown>): LabelKey {
    const unexpected = Object.keys(labels).filter((name) => !this.labelNames.includes(name));
    if (unexpected.length > 0) {
      throw new Error(`unexpected labels for ${this.name}: ${unexpected.sort().join(', ')}`);
    }
    return this.labelNames.map((name) => [name, String(labels[name] ?? '')] as const);
  }

  protected keyId(key: LabelKey): string {
    return JSON.stringify(key);
  }

  abstract render(): string[];
}

export class Counter extends Metric {
  readonly metricType = 'counter';
  private readonly samples = new Map<string, { key: LabelKey; value: number }>();

  inc(amount = 1, labels: Record<string, unknown> = {}): void {
    if (amount < 0) throw new Error('counter cannot decrease');
    const key = this.key(labels);
    const id = this.keyId(key);
    const existing = this.samples.get(id);
    if (existing) existing.value += amount;
    else this.samples.set(id, { key, value: amount });
  }

  render(): string[] {
    return [...this.samples.values()].map(
      ({ key, value }) => `${this.name}${renderLabels(key)} ${formatNumber(value)}`,
    );
  }
}

export class Gauge extends Metric {
  readonly metricType = 'gauge';
  private readonly samples = new Map<string, { key: LabelKey; value: number }>();

  set(value: number, labels: Record<string, unknown> = {}): void {
    const key = this.key(labels);
    this.samples.set(this.keyId(key), { key, value });
  }

  inc(amount = 1, labels: Record<string, unknown> = {}): void {
    const key = this.key(labels);
    const id = this.keyId(key);
    const existing = this.samples.get(id);
    if (existing) existing.value += amount;
    else this.samples.set(id, { key, value: amount });
  }

  dec(amount = 1, labels: Record<string, unknown> = {}): void {
    this.inc(-amount, labels);
  }

  render(): string[] {
    return [...this.samples.values()].map(
      ({ key, value }) => `${this.name}${renderLabels(key)} ${formatNumber(value)}`,
    );
  }
}

export class Histogram extends Metric {
  readonly metricType = 'histogram';
  private readonly buckets: number[];
  private readonly samples = new Map<
    string,
    { key: LabelKey; count: number; sum: number; buckets: number[] }
  >();

  constructor(
    name: string,
    documentation: string,
    labelNames: readonly string[] = [],
    buckets: readonly number[] = DEFAULT_BUCKETS,
  ) {
    super(name, documentation, labelNames);
    const bounds = [...buckets];
    if (bounds.length === 0 || Number.isFinite(bounds[bounds.length - 1])) {
      bounds.push(Number.POSITIVE_INFINITY);
    }
    this.buckets = bounds;
  }

  observe(value: number, labels: Record<string, unknown> = {}): void {
    const key = this.key(labels);
    const id = this.keyId(key);
    let series = this.samples.get(id);
    if (!series) {
      series = { key, count: 0, sum: 0, buckets: this.buckets.map(() => 0) };
      this.samples.set(id, series);
    }
    series.count += 1;
    series.sum += value;
    for (let i = 0; i < this.buckets.length; i += 1) {
      const bound = this.buckets[i]!;
      if (value <= bound) series.buckets[i] = (series.buckets[i] ?? 0) + 1;
    }
  }

  render(): string[] {
    const lines: string[] = [];
    for (const series of this.samples.values()) {
      const labels = renderLabels(series.key);
      for (let i = 0; i < this.buckets.length; i += 1) {
        const bound = this.buckets[i]!;
        const le = Number.isFinite(bound) ? formatNumber(bound) : '+Inf';
        lines.push(
          `${this.name}_bucket${mergeBucketLabel(labels, le)} ${series.buckets[i] ?? 0}`,
        );
      }
      lines.push(`${this.name}_sum${labels} ${formatNumber(series.sum)}`);
      lines.push(`${this.name}_count${labels} ${series.count}`);
    }
    return lines;
  }
}

export class Registry {
  private readonly metrics = new Map<string, Metric>();

  register<T extends Metric>(metric: T): T {
    if (this.metrics.has(metric.name)) {
      throw new Error(`metric already registered: ${metric.name}`);
    }
    this.metrics.set(metric.name, metric);
    return metric;
  }

  render(): string {
    const lines: string[] = [];
    for (const metric of this.metrics.values()) {
      lines.push(`# HELP ${metric.name} ${metric.documentation}`);
      lines.push(`# TYPE ${metric.name} ${metric.metricType}`);
      lines.push(...metric.render());
    }
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
  }
}

export function createDefaultMetrics(): {
  registry: Registry;
  up: Gauge;
  httpRequests: Counter;
  httpLatency: Histogram;
} {
  const registry = new Registry();
  const up = registry.register(new Gauge('up', 'Process is up (1 means running).'));
  up.set(1);
  const httpRequests = registry.register(
    new Counter(
      'http_requests_total',
      'Total HTTP requests handled, by method, route template and status.',
      ['method', 'path', 'status'],
    ),
  );
  const httpLatency = registry.register(
    new Histogram(
      'http_request_duration_seconds',
      'HTTP request latency in seconds, by method and route template.',
      ['method', 'path'],
    ),
  );
  return { registry, up, httpRequests, httpLatency };
}