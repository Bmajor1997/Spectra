/**
 * Prototype hardening for the webview.
 *
 * Tauri's `freezePrototype` option calls `Object.freeze(Object.prototype)`.
 * A plain freeze triggers JavaScript's "override mistake": in strict code,
 * `obj.toString = fn` on an ordinary object throws, because the inherited
 * `Object.prototype.toString` is non-writable. Monaco uses exactly that
 * pattern (`KeyCodeUtils.toString = toString`), so with the plain freeze the
 * first file selection threw inside React, unmounting the whole app (the
 * black screen).
 *
 * This keeps the protection (nothing can add, remove or replace properties of
 * the hardened prototypes, so prototype pollution still fails) while making
 * shadowing work: each data property becomes a getter/setter pair whose
 * setter defines an own property on the receiving object, as SES lockdown
 * does. Assigning through the prototype itself still throws.
 */

const realm_prototypes = (realm: typeof globalThis) => [realm.Object.prototype];

function tame_overrides(proto: object, realm: typeof globalThis) {
  const { defineProperty, getOwnPropertyDescriptors } = realm.Object;
  const descriptors = getOwnPropertyDescriptors(proto) as Record<string | symbol, PropertyDescriptor>;
  for (const key of Reflect.ownKeys(descriptors)) {
    const desc = descriptors[key as string];
    // Accessors (e.g. __proto__) and already non-configurable entries keep their behaviour.
    if (!('value' in desc) || !desc.configurable || !desc.writable) continue;
    const value = desc.value;
    defineProperty(proto, key, {
      configurable: false,
      enumerable: desc.enumerable,
      get() {
        return value;
      },
      set(this: object, next: unknown) {
        if (this === proto) {
          throw new TypeError(`Cannot assign to read only property '${String(key)}' of a hardened prototype`);
        }
        defineProperty(this, key, { value: next, writable: true, enumerable: true, configurable: true });
      },
    });
  }
}

/** Harden a realm's prototypes. Idempotent; returns true if it ran. */
export function harden_prototypes(realm: typeof globalThis = globalThis): boolean {
  let changed = false;
  for (const proto of realm_prototypes(realm)) {
    if (realm.Object.isFrozen(proto)) continue;
    tame_overrides(proto, realm);
    realm.Object.freeze(proto);
    changed = true;
  }
  return changed;
}
