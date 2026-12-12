import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dataFile } from './paths';
import type { Job, Material, Project, Topic, Work } from './types';

export class Collection<T extends { id: string }> {
  private items: T[] | null = null;
  constructor(private readonly name: string) {}

  private file() { return dataFile(`${this.name}.json`); }

  private load(): T[] {
    if (!this.items) {
      const f = this.file();
      this.items = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
    }
    return this.items!;
  }

  private save() {
    const f = this.file();
    writeFileSync(`${f}.tmp`, JSON.stringify(this.items, null, 1));
    renameSync(`${f}.tmp`, f);
  }

  all(): T[] { return [...this.load()]; }
  get(id: string): T | undefined { return this.load().find((t) => t.id === id); }

  put(item: T): T {
    const items = this.load();
    const i = items.findIndex((t) => t.id === item.id);
    if (i >= 0) items[i] = item; else items.push(item);
    this.save();
    return item;
  }

  update(id: string, fn: (t: T) => T): T {
    const cur = this.get(id);
    if (!cur) throw new Error(`未找到 ${this.name}/${id}`);
    return this.put(fn(cur));
  }

  remove(id: string): void {
    this.items = this.load().filter((t) => t.id !== id);
    this.save();
  }
}

let cache: Record<string, Collection<any>> = {};
function lazy<T extends { id: string }>(name: string): Collection<T> {
  return (cache[name] ??= new Collection<T>(name));
}

export const stores = {
  get projects() { return lazy<Project>('projects'); },
  get materials() { return lazy<Material>('materials'); },
  get topics() { return lazy<Topic>('topics'); },
  get works() { return lazy<Work>('works'); },
  get jobs() { return lazy<Job>('jobs'); },
};

export function resetStoresForTest() { cache = {}; }
