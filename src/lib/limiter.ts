/** Runs at most `limit` tasks at once; queued tasks start in FIFO order. */
export class Limiter {
  private running = 0;
  private waiting: { start: () => void; signal?: AbortSignal; reject: (e: unknown) => void }[] = [];

  private limit = 1;

  constructor(limit: number) {
    this.setLimit(limit);
  }

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit);
    this.drain();
  }

  get pending(): number {
    return this.waiting.length;
  }

  get active(): number {
    return this.running;
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const entry = {
        signal,
        reject,
        start: () => {
          this.running++;
          task()
            .then(resolve, reject)
            .finally(() => {
              this.running--;
              this.drain();
            });
        },
      };
      signal?.addEventListener(
        "abort",
        () => {
          const i = this.waiting.indexOf(entry);
          if (i !== -1) {
            this.waiting.splice(i, 1);
            reject(signal.reason);
          }
        },
        { once: true },
      );
      this.waiting.push(entry);
      this.drain();
    });
  }

  private drain(): void {
    while (this.running < this.limit && this.waiting.length) {
      this.waiting.shift()!.start();
    }
  }
}
