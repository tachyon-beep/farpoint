import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

interface Entry {
  episode: string;
  amount: number;
  open: boolean;
}
/**
 * Spending of a run, kept on disk. An amount is written down before the request it is meant for, so whatever was under way
 * when a run was cut off counts in full when it is resumed.
 */
export class Ledger {
  private entries = new Map<number, Entry>();
  private file: string;
  private limit: number;
  constructor(file: string, limit = Infinity) {
    this.file = file;
    this.limit = limit;
    if (!existsSync(file)) return;
    const text = readFileSync(file, 'utf8'),
      whole = text.slice(0, text.lastIndexOf('\n') + 1);
    // A line cut off while being written belongs to a request that was never sent.
    if (whole.length < text.length) writeFileSync(file, whole);
    for (const l of whole.split('\n')) if (l) this.note(JSON.parse(l));
  }
  private note(l: { id: number; episode?: string; reserved?: number; paid?: number }): void {
    if (l.reserved !== undefined) this.entries.set(l.id, { episode: l.episode!, amount: l.reserved, open: true });
    else if (l.paid !== undefined) Object.assign(this.entries.get(l.id)!, { amount: l.paid, open: false });
  }
  private write(l: Parameters<Ledger['note']>[0]): void {
    appendFileSync(this.file, JSON.stringify(l) + '\n');
    this.note(l);
  }
  get total(): number {
    return this.sum(() => true);
  }
  get left(): number {
    return this.limit - this.total;
  }
  /** Spending of the episodes whose name starts with a prefix. */
  of(prefix: string): number {
    return this.sum((e) => e.episode.startsWith(prefix));
  }
  private sum(f: (e: Entry) => boolean): number {
    let n = 0;
    for (const e of this.entries.values()) if (f(e)) n += e.amount;
    return n;
  }
  /** Sets an amount aside, or returns null if the limit does not allow it. */
  reserve(episode: string, amount: number): number | null {
    if (this.total + amount > this.limit) return null;
    const id = this.entries.size + 1;
    this.write({ id, episode, reserved: amount });
    return id;
  }
  settle(id: number, paid: number): void {
    this.write({ id, paid });
  }
}
