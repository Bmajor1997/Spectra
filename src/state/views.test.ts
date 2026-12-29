import { beforeEach, describe, expect, it } from 'vitest';
import { GUARDIAN_GROUPS, SECTIONS, group_of } from '../guardian/center';
import { WORKSPACES, hides_console, useShell } from './shell';
import { NUMBERED, RAIL, VIEWS, panel_pixels, parse_views, place_name, useViews, view_of } from './views';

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
    expect(group_of('Quarantine and Recovery').label).toBe('Incidents');
  });

  it('is off unless chosen, and keeps the workspace when switched', () => {
    useShell.getState().go('mission');
    useShell.getState().set_views(true);
    expect(useShell.getState().workspace).toBe('mission');
    expect(view_of('mission').id).toBe('agents');
    expect(place_name('mission')).toBe('Agents · Assignments and handoffs');
    expect(place_name('guardian')).toBe('Guardian');
  });

  it('shows conversations in the Agents view only', () => {
    expect(hides_console('explorer', true)).toBe(true);
    expect(hides_console('communication', true)).toBe(false);
    expect(hides_console('explorer', false)).toBe(false);
  });

  it('returns to the tab a view was left on', () => {
    useShell.getState().go('replay');
    useViews.getState().open('explorer');
    expect(useShell.getState().workspace).toBe('explorer');
    useViews.getState().open('history');
    expect(useShell.getState().workspace).toBe('replay');
  });

  it('gives the panel the whole width when there is no room for a map beside it', () => {
    expect(panel_pixels('narrow', 1500)).toBe(400);
    expect(panel_pixels('narrow', 1000)).toBe(360);
    expect(panel_pixels('half', 1500)).toBe(780);
    expect(panel_pixels('narrow', 700)).toBe(700);
    expect(panel_pixels('full', 1500)).toBe(1500);
  });

  it('restores only valid widths and tabs', () => {
    expect(parse_views('nope')).toEqual({ widths: {}, tabs: {}, list: false });
    expect(parse_views('null')).toEqual({ widths: {}, tabs: {}, list: false });
    expect(parse_views('{"list":"yes"}').list).toBe(false);
    expect(parse_views('{"list":true}').list).toBe(true);
    expect(
      parse_views(JSON.stringify({ widths: { review: 'full', agents: 'huge' }, tabs: { history: 'replay', review: 'mission' } })),
    ).toEqual({ widths: { review: 'full' }, tabs: { history: 'replay' }, list: false });
  });
});

it('gives Checks the whole width until the person chooses another', () => {
  useViews.setState({ widths: {}, step: 'changes' });
  expect(useViews.getState().width_of('review')).toBe('half');
  useViews.getState().set_step('checks');
  expect(useViews.getState().width_of('review')).toBe('full');
  useViews.getState().set_width('review', 'narrow');
  expect(useViews.getState().width_of('review')).toBe('narrow');
});
