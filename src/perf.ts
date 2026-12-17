import type { Game } from './game';

const N = 150;
/** Frames longer than this (ms) count as a stutter: a missed vsync at 60 Hz, with a little slack. */
const LONG = 25;

/**
 * On-screen readout for chasing stutters on a phone, where there's no profiler to hand (load with #perf).
 *
 * The graph is the last few seconds of frames: each bar is the time since the frame before, the bright
 * part the JavaScript in it (game update and draw calls). A tall bar that's mostly dim is time spent
 * outside the script: the GPU, the browser, the compositor. The text keeps count since the page loaded.
 */
export class Perf {
  private cv = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private gap = new Float32Array(N);
  private js = new Float32Array(N);
  private i = 0;
  private prev = 0;
  private t0 = 0;
  private start = performance.now();
  private drawn = 0;
  private long = 0;
  private longJs = 0;
  private worst = 0;
  private frames = 0;
  private fps = 0;
  private fpsAt = 0;

  constructor(private game: Game, private ratio: () => number) {
    const c = this.cv;
    c.style.cssText = 'position:fixed;left:50%;bottom:6px;transform:translateX(-50%);width:240px;height:92px;z-index:20;pointer-events:none;background:rgba(0,8,12,0.72);border:1px solid rgba(136,255,255,0.3);border-radius:6px';
    c.width = 240 * 2;
    c.height = 92 * 2;
    this.g = c.getContext('2d')!;
    document.body.append(c);
  }

  /** Top of the frame, with the frame's rAF time. */
  begin(now: number) {
    if (this.prev) {
      const d = now - this.prev;
      this.gap[this.i] = d;
      if (d > LONG && d < 1000) {
        this.long++;
        this.worst = Math.max(this.worst, d);
      }
    }
    this.prev = now;
    this.t0 = performance.now();
  }

  /** End of the frame's work. */
  end() {
    const js = performance.now() - this.t0;
    this.js[this.i] = js;
    if (this.gap[this.i] > LONG && js > LONG * 0.6) this.longJs++;
    this.i = (this.i + 1) % N;
    this.frames++;
    const t = performance.now();
    if (t - this.fpsAt >= 1000) {
      this.fps = (this.frames * 1000) / (t - this.fpsAt);
      this.frames = 0;
      this.fpsAt = t;
    }
    if (t - this.drawn > 100) {
      this.drawn = t;
      this.draw();
    }
  }

  private draw() {
    const g = this.g;
    const W = this.cv.width, H = this.cv.height;
    g.clearRect(0, 0, W, H);
    // Graph: bottom 80 px, 50 ms full height, a line at 60 fps.
    const gh = 80, base = H - 6, k = gh / 50, bw = W / N;
    for (let j = 0; j < N; j++) {
      const ix = (this.i + j) % N;
      const d = Math.min(50, this.gap[ix]), js = Math.min(d, this.js[ix]);
      g.fillStyle = d > LONG ? 'rgba(255,80,110,0.55)' : 'rgba(136,255,255,0.35)';
      g.fillRect(j * bw, base - d * k, bw - 1, d * k);
      g.fillStyle = d > LONG ? '#ff5070' : '#8ff';
      g.fillRect(j * bw, base - js * k, bw - 1, js * k);
    }
    g.fillStyle = 'rgba(255,255,255,0.5)';
    g.fillRect(0, base - 16.7 * k, W, 1);
    // Text.
    const m = this.game.music, a = this.game.audio.ctx;
    const secs = (performance.now() - this.start) / 1000;
    const clock = `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
    const lines = [
      `${this.fps.toFixed(0)} fps  ${this.ratio()}x ${innerWidth}x${innerHeight}  ${clock}`,
      `stutters ${this.long} (js ${this.longJs})  worst ${this.worst.toFixed(0)}ms`,
      `audio late ${m?.late ?? '-'}  timer gap ${m ? m.timerGap.toFixed(0) : '-'}ms  out ${a ? ((a.baseLatency + (a.outputLatency || 0)) * 1000).toFixed(0) : '-'}ms`,
    ];
    g.font = '20px ui-monospace, Menlo, monospace';
    g.fillStyle = '#cff';
    lines.forEach((l, j) => g.fillText(l, 8, 24 + j * 24));
  }
}
