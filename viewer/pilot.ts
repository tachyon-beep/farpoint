import { clamp } from '../src/core/vec.ts';
import type { ToolReply } from '../src/server/contract.ts';
import { callTool } from './api.ts';
import { toast } from './hud.ts';
import type { Store } from './store.ts';

export const WARPS = [1, 5, 50, 1000, 10000];
export const ATTITUDES = [
  'free',
  'hold',
  'prograde',
  'retrograde',
  'normal',
  'antinormal',
  'radial_out',
  'radial_in',
  'surface_prograde',
  'surface_retrograde',
  'up',
  'sun',
  'anti_sun',
  'node',
  'target',
  'pitch_heading',
];
/** Wall-clock length of one real-time step, s. */
const CHUNK = 0.4;
interface Settings {
  throttle?: number;
  attitude?: string;
  pitch?: number;
  heading?: number;
  rcs?: boolean;
}

/** Sends flight commands. Rapid changes are merged so that only the newest values reach the server. */
export class Pilot {
  vessel: string | null = null;
  running = false;
  warp = 0;
  /** Called before a command that changes the live state. */
  onAct: () => void = () => {};
  private queued: Settings | null = null;
  /** Values sent but not yet visible in the polled state. */
  private sent: Settings = {};
  private asked: { vessel: string; pitch: number; heading: number } | null = null;
  private sending = false;
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  private get view() {
    return this.store.get(this.vessel);
  }
  get throttle(): number {
    return this.queued?.throttle ?? this.sent.throttle ?? this.view?.throttle ?? 0;
  }
  /** Commanded pitch and heading: what was last asked for, else where the nose points. */
  get pitch(): number {
    return this.aim()?.pitch ?? this.view?.telemetry.pitch ?? 90;
  }
  get heading(): number {
    // Heading means nothing with the nose straight up, so launches start out eastward.
    return this.aim()?.heading ?? ((this.view?.telemetry.pitch ?? 90) > 88 ? 90 : (this.view?.telemetry.heading ?? 90));
  }
  private aim(): { pitch: number; heading: number } | null {
    const a = this.asked;
    return a && a.vessel === this.vessel && (this.sending || this.view?.attitude === 'pitch_heading') ? a : null;
  }

  set(s: Settings): void {
    if (!this.vessel) return;
    // A direct mode and pitch/heading exclude each other.
    if (s.attitude) this.asked = null;
    if (s.pitch !== undefined && s.heading !== undefined) this.asked = { vessel: this.vessel, pitch: s.pitch, heading: s.heading };
    if (s.attitude && this.queued) {
      delete this.queued.pitch;
      delete this.queued.heading;
    }
    if (s.pitch !== undefined && this.queued) delete this.queued.attitude;
    this.queued = { ...this.queued, ...s };
    void this.flush();
  }
  nudge(dPitch: number, dHeading: number): void {
    const p = clamp(Math.round(this.pitch + dPitch), -90, 90),
      h = ((Math.round(this.heading + dHeading) % 360) + 360) % 360;
    this.set({ pitch: p, heading: h });
  }
  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    this.onAct();
    while (this.queued) {
      const s = this.queued;
      this.queued = null;
      this.sent = { ...this.sent, ...s };
      const r = await callTool('set_controls', { vessel: this.vessel, ...s });
      if (!r.ok) {
        this.queued = null;
        toast(r.text, true);
      }
      await this.store.poll();
    }
    this.sent = {};
    this.sending = false;
  }

  async act(name: string, args: Record<string, unknown>, fail: (why: string) => void = (why) => toast(why, true)): Promise<ToolReply> {
    this.onAct();
    const r = await callTool(name, args);
    if (!r.ok) fail(r.text);
    await this.store.poll();
    return r;
  }
  stage(): void {
    if (this.vessel) void this.act('stage', { vessel: this.vessel });
  }
  async advance(seconds: number): Promise<void> {
    if (!(seconds > 0)) {
      toast('Enter a positive number of seconds.', true);
      return;
    }
    const r = await this.act('advance', { seconds, stop_on: 'all' });
    if (r.ok) this.explain(r.data);
  }
  /** Reports an early stop. Returns true when time ran its full length. */
  private explain(data: unknown): boolean {
    const d = data as { reason?: string; events?: string[] } | undefined,
      why = d?.reason ?? 'time elapsed';
    if (why === 'time elapsed') return true;
    const type = why.replace(/^event: /, ''),
      line = d?.events?.findLast((e) => typeof e === 'string' && e.includes(`${type}:`))?.replace(/^\[[^\]]*\]\s*\w+:\s*/, '');
    toast(`Time stopped: ${line ?? why}`);
    return false;
  }
  toggleRun(): void {
    if (this.running) this.running = false;
    else {
      this.running = true;
      void this.run();
    }
  }
  shiftWarp(d: number): void {
    this.warp = clamp(this.warp + d, 0, WARPS.length - 1);
  }

  private async run(): Promise<void> {
    this.onAct();
    while (this.running) {
      const t0 = performance.now(),
        r = await callTool('advance', { seconds: WARPS[this.warp] * CHUNK, stop_on: 'all' });
      if (!r.ok) {
        this.running = false;
        toast(r.text, true);
      } else if (!this.explain(r.data)) this.running = false;
      void this.store.poll();
      if (this.running) await new Promise((f) => setTimeout(f, Math.max(0, CHUNK * 1000 - (performance.now() - t0))));
    }
  }
}
