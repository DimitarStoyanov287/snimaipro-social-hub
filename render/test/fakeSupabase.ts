// Tiny in-memory stand-in for the supabase-js query builder (just what SupabaseStore uses).
type Row = Record<string, any>;
export class FakeSupabase {
  tables: Record<string, Row[]> = {};
  constructor(init: Record<string, Row[]> = {}) { this.tables = init; }
  from(t: string) { return new Q(this, t); }
}
class Q implements PromiseLike<{ data: any; error: null; status: number }> {
  private op: 'select' | 'update' | 'insert' = 'select';
  private patch: Row | Row[] = {};
  private filters: Array<(r: Row) => boolean> = [];
  private ord: { col: string; asc: boolean } | null = null;
  private lim = Infinity;
  private ret = false;
  constructor(private db: FakeSupabase, private t: string) {}
  select(_c?: string) { if (this.op !== 'select') this.ret = true; return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.patch = p; return this; }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
  lt(c: string, v: string) { this.filters.push((r) => r[c] != null && r[c] < v); return this; }
  in(c: string, v: unknown[]) { this.filters.push((r) => v.includes(r[c])); return this; }
  not(c: string, _op: string, v: unknown) { this.filters.push((r) => r[c] !== v); return this; }
  order(col: string, o?: { ascending?: boolean }) { this.ord = { col, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.lim = n; return this; }
  range(from: number, to: number) { this.off = from; this.lim = to - from + 1; return this; }
  private off = 0;
  then<A, B>(ok?: (v: any) => A | PromiseLike<A>, bad?: (e: unknown) => B | PromiseLike<B>) {
    return Promise.resolve(this.run()).then(ok, bad);
  }
  private run() {
    const rows = (this.db.tables[this.t] ??= []);
    if (this.op === 'insert') {
      const add = (Array.isArray(this.patch) ? this.patch : [this.patch]).map((r) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r }));
      rows.push(...add);
      return { data: this.ret ? add : null, error: null, status: 201 };
    }
    let hit = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.ord) { const { col, asc } = this.ord; hit = [...hit].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1)); }
    hit = hit.slice(this.off, this.off + this.lim);
    if (this.op === 'update') {
      for (const r of hit) Object.assign(r, this.patch, { updated_at: new Date().toISOString() });
      return { data: this.ret ? hit.map((r) => ({ ...r })) : null, error: null, status: 200 };
    }
    return { data: hit.map((r) => ({ ...r })), error: null, status: 200 };
  }
}
