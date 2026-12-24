import { describe, expect, it } from 'vitest';
import { command_for, SHORTCUTS } from './shortcuts';

const press = (
  key: string,
  mods: Partial<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }> = {},
  code?: string,
) => ({
  key,
  code,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});

describe('keyboard shortcuts', () => {
  it('maps modifier shortcuts anywhere, including while typing', () => {
    expect(command_for(press('`', { ctrl: true }), true)).toBe('console');
    expect(command_for(press('M', { ctrl: true, shift: true }), true)).toBe('problems');
    expect(command_for(press(',', { meta: true }), true)).toBe('settings');
    expect(command_for(press('/', { ctrl: true }), true)).toBe('shortcuts');
    expect(command_for(press('ß', { ctrl: true, alt: true }, 'KeyS'), false)).toBe('emergency');
  });

  it('leaves plain keys to text fields and the editor', () => {
    expect(command_for(press('?'), true)).toBeNull();
    expect(command_for(press('?'), false)).toBe('shortcuts');
    expect(command_for(press('F10', { shift: true }), true)).toBeNull();
    expect(command_for(press('ContextMenu'), false)).toBe('menu');
    expect(command_for(press('b', { ctrl: true }), true)).toBeNull();
  });

  it('goes to workspaces by physical digit key', () => {
    expect(command_for(press('¡', { alt: true }, 'Digit1'), false)).toBe('workspace-1');
    expect(command_for(press('9', { alt: true }, 'Digit9'), true)).toBe('workspace-9');
    expect(command_for(press('0', { alt: true }, 'Digit0'), false)).toBeNull();
    expect(command_for(press('1', { alt: true, ctrl: true }, 'Digit1'), false)).toBeNull();
  });

  it('does not map Ctrl+K, Ctrl+S or browser keys here', () => {
    expect(command_for(press('k', { ctrl: true }), false)).toBeNull();
    expect(command_for(press('s', { ctrl: true }), true)).toBeNull();
    expect(command_for(press('r', { ctrl: true }), false)).toBeNull();
  });

  it('lists every handled command in the reference', () => {
    const listed = new Set(SHORTCUTS.map((s) => s.command).filter(Boolean));
    for (const c of ['shortcuts', 'console', 'problems', 'settings', 'sidebar', 'emergency', 'menu'])
      expect(listed).toContain(c);
  });
});
