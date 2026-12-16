/**
 * Touch controls: a walk pad in the bottom-left corner, always drawn faintly so its edge shows where it starts; a
 * finger that lands inside it walks (push past the ring to run). Anywhere else, dragging looks around and a short
 * tap is a "tap" (targeting), on the left half of the screen as much as the right. Both pointers are tracked by
 * pointerId so they work simultaneously.
 */
export class TouchInput {
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private axis: [number, number] = [0, 0];
  private lookId: number | null = null;
  private last = { x: 0, y: 0 };
  private start = { x: 0, y: 0, t: 0 };
  private dx = 0;
  private dy = 0;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  /** Knob travel. Up to `walkRadius` the speed scales with the drag; beyond it you run, up to the outer radius. */
  readonly radius = 96;
  readonly walkRadius = 46;
  /** A finger landing this far from the pad's centre (px) walks: its drawn ring, and a little slack. */
  readonly padRadius = 80;
  onTap?: (x: number, y: number) => void;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    hud: HTMLElement,
  ) {
    this.base = document.createElement('div');
    this.base.className = 'joy';
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.base.appendChild(this.knob);
    hud.appendChild(this.base);

    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** The pad's centre on screen (it is laid out by the style sheet). */
  private padCentre(): { x: number; y: number } {
    const r = this.base.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === 'mouse') return;
    this.canvas.setPointerCapture?.(e.pointerId);
    const c = this.padCentre();
    const onPad = Math.hypot(e.clientX - c.x, e.clientY - c.y) <= this.padRadius;
    if (onPad && this.joyId === null) {
      this.joyId = e.pointerId;
      this.joyOrigin = c;
      this.axis = [0, 0];
      this.base.classList.add('active');
      this.move(e);
    } else if (this.lookId === null) {
      this.lookId = e.pointerId;
      this.last = { x: e.clientX, y: e.clientY };
      this.start = { x: e.clientX, y: e.clientY, t: performance.now() };
    }
  }

  private move(e: PointerEvent): void {
    if (e.pointerId === this.joyId) {
      let vx = e.clientX - this.joyOrigin.x;
      let vy = e.clientY - this.joyOrigin.y;
      const len = Math.hypot(vx, vy);
      if (len > this.radius) {
        vx = (vx / len) * this.radius;
        vy = (vy / len) * this.radius;
      }
      this.knob.style.transform = `translate(${vx}px, ${vy}px)`;
      const dead = 6;
      // 0..1 over the inner zone (walk), 1..2 over the outer zone (run)
      const mag = len <= this.walkRadius ? Math.max(0, len - dead) / (this.walkRadius - dead) : 1 + (len - this.walkRadius) / (this.radius - this.walkRadius);
      const n = len > 0 ? Math.min(2, mag) / len : 0;
      this.axis = [vx * n, -vy * n];
      this.base.classList.toggle('running', mag > 1.15);
    } else if (e.pointerId === this.lookId) {
      this.dx += e.clientX - this.last.x;
      this.dy += e.clientY - this.last.y;
      this.last = { x: e.clientX, y: e.clientY };
    }
  }

  private up(e: PointerEvent): void {
    if (e.pointerId === this.joyId) {
      this.joyId = null;
      this.axis = [0, 0];
      this.base.classList.remove('active', 'running');
      this.knob.style.transform = 'translate(0px, 0px)';
    } else if (e.pointerId === this.lookId) {
      const moved = Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y);
      if (moved < 10 && performance.now() - this.start.t < 300) this.onTap?.(e.clientX, e.clientY);
      this.lookId = null;
    }
  }

  moveAxis(): [number, number] {
    return this.axis;
  }

  consumeLook(): [number, number] {
    const r: [number, number] = [this.dx, this.dy];
    this.dx = 0;
    this.dy = 0;
    return r;
  }
}
