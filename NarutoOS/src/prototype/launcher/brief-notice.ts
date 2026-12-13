import type { BriefPhase } from '../../shared/model';

// The timer owns only this acknowledgement. A newer operation or an error
// may already be on screen by the time a queued callback runs.
export class BriefNotice {
  private timer?: ReturnType<typeof setTimeout>;
  phase?: BriefPhase;

  constructor(private readonly emit: () => void) {}

  show() {
    this.clear();
    this.phase = 'visible';
    const fade = this.timer = setTimeout(() => {
      if (this.timer !== fade) return;
      this.phase = 'fading';
      const end = this.timer = setTimeout(() => {
        if (this.timer !== end) return;
        this.clear();
        this.emit();
      }, 250);
      this.emit();
    }, 4750);
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.phase = undefined;
  }
}
