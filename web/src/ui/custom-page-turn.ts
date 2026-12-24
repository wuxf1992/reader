/** A new chapter can start immediately while a cancelled fetch is still settling. */
export class PageTurnQueue {
  private tail = Promise.resolve();
  private epoch = 0;

  cancel(): void {
    this.epoch++;
    this.tail = Promise.resolve();
  }

  enqueue(turn: (current: () => boolean, last: () => boolean) => Promise<void>): Promise<void> {
    const epoch = this.epoch;
    const current = () => epoch === this.epoch;
    const run = () => (current() ? turn(current, () => this.tail === pending) : undefined);
    const pending: Promise<void> = this.tail.then(run, run);
    this.tail = pending;
    return pending;
  }
}
