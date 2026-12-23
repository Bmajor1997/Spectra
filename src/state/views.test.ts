import { beforeEach, describe, expect, it } from 'vitest';
import { GUARDIAN_GROUPS, SECTIONS, groupOf } from '../guardian/center';
import { WORKSPACES, hidesConsole, useShell } from './shell';
import { NUMBERED, RAIL, VIEWS, panelPixels, parseViews, placeName, useViews, viewOf } from './views';

beforeEach(() => {
  useShell.setState({ workspace: 'explorer', views: false });
  useViews.setState({ widths: {}, tabs: {} });
});

describe('the new layout', () => {
  it('has exactly one place for every workspace, so nothing is lost', () => {
    const placed = VIEWS.flatMap((v) => v.tabs.map((t) => t.workspace));
    expect([...placed].sort()).toEqual([...WORKSPACES].sort());
  });

  it('reaches every view from the rail, the title bar or a number key', () => {
    expect([...RAIL, 'guardian', 'attention'].sort()).toEqual(VIEWS.map((v) => v.id).sort());
    expect(NUMBERED).toHaveLength(5);
  });

  it('shows every Guardian section in one of five groups', () => {
    expect(GUARDIAN_GROUPS).toHaveLength(5);
    expect(GUARDIAN_GROUPS.flatMap((g) => g.sections).sort()).toEqual([...SECTIONS].sort());
    expect(groupOf('Quarantine and Recovery').label).toBe('Incidents');
  });

  it('is off unless chosen, and keeps the workspace when switched', () => {
    useShell.getState().go('mission');
    useShell.getState().setViews(true);
    expect(useShell.getState().workspace).toBe('mission');
    expect(viewOf('mission').id).toBe('agents');
    expect(placeName('mission')).toBe('Agents · Assignments and handoffs');
    expect(placeName('guardian')).toBe('Guardian');
  });

  it('shows conversations in the Agents view only', () => {
    expect(hidesConsole('explorer', true)).toBe(true);
    expect(hidesConsole('communication', true)).toBe(false);
    expect(hidesConsole('explorer', false)).toBe(false);
  });

  it('returns to the tab a view was left on', () => {
    useShell.getState().go('replay');
    useViews.getState().open('explorer');
    expect(useShell.getState().workspace).toBe('explorer');
    useViews.getState().open('history');
    expect(useShell.getState().workspace).toBe('replay');
  });

  it('gives the panel the whole width when there is no room for a map beside it', () => {
    expect(panelPixels('narrow', 1500)).toBe(400);
    expect(panelPixels('narrow', 1000)).toBe(360);
    expect(panelPixels('half', 1500)).toBe(780);
    expect(panelPixels('narrow', 700)).toBe(700);
    expect(panelPixels('full', 1500)).toBe(1500);
  });

  it('restores only valid widths and tabs', () => {
    expect(parseViews('nope')).toEqual({ widths: {}, tabs: {}, list: false });
    expect(parseViews('null')).toEqual({ widths: {}, tabs: {}, list: false });
    expect(parseViews('{"list":"yes"}').list).toBe(false);
    expect(parseViews('{"list":true}').list).toBe(true);
    expect(
      parseViews(JSON.stringify({ widths: { review: 'full', agents: 'huge' }, tabs: { history: 'replay', review: 'mission' } })),
    ).toEqual({ widths: { review: 'full' }, tabs: { history: 'replay' }, list: false });
  });
});
