/** Browser-style back/forward navigation over focus targets (node paths). */
export class NavHistory {
  private stack: string[];
  private cursor: number;
  private readonly limit: number;

  constructor(initial: string, limit = 200) {
    this.stack = [initial];
    this.cursor = 0;
    this.limit = limit;
  }

  get current(): string {
    return this.stack[this.cursor];
  }
  get canBack(): boolean {
    return this.cursor > 0;
  }
  get canForward(): boolean {
    return this.cursor < this.stack.length - 1;
  }

  push(path: string): void {
    if (path === this.current) return;
    this.stack = this.stack.slice(0, this.cursor + 1);
    this.stack.push(path);
    if (this.stack.length > this.limit) this.stack.shift();
    this.cursor = this.stack.length - 1;
  }

  back(): string | null {
    if (!this.canBack) return null;
    this.cursor--;
    return this.current;
  }

  forward(): string | null {
    if (!this.canForward) return null;
    this.cursor++;
    return this.current;
  }

  /** Remove entries for paths that no longer exist. */
  prune(exists: (p: string) => boolean): void {
    const cur = this.current;
    this.stack = this.stack.filter(exists);
    if (this.stack.length === 0) this.stack = [''];
    const idx = this.stack.lastIndexOf(cur);
    this.cursor = idx >= 0 ? idx : this.stack.length - 1;
  }
}
