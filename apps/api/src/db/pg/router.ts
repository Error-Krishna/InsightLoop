import { isPgEnabledForModule } from '../postgres.js';

/**
 * Dynamically routes static repository calls between the transitional MongoDB
 * implementation and the PostgreSQL 17 Drizzle implementation per module cutover flag,
 * preserving full Vitest `vi.spyOn` compatibility in both modes.
 */
export function createModuleRepoProxy<T extends object>(
  moduleName: string,
  mongoRepo: T,
  pgRepo: Partial<T>
): T {
  const activeTarget = (prop: PropertyKey): object => {
    if (isPgEnabledForModule(moduleName) && prop in pgRepo) {
      return pgRepo;
    }
    return mongoRepo;
  };

  return new Proxy(mongoRepo, {
    get(_target, prop) {
      const target = activeTarget(prop);
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    set(_target, prop, value) {
      const target = activeTarget(prop);
      return Reflect.set(target, prop, value, target);
    },
    defineProperty(_target, prop, descriptor) {
      const target = activeTarget(prop);
      return Reflect.defineProperty(target, prop, descriptor);
    },
    getOwnPropertyDescriptor(_target, prop) {
      const target = activeTarget(prop);
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
}
