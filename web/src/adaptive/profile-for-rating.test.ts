// Requirements: profile-for-rating.ts header (mu schedule, classic above level 3), owner 2026-12-19 "Leitern nur bei ganz schwachen Spielern, schnell abregeln".
import { describe, expect, it } from 'vitest';
import { MU_FADE_ELO, MU_MAX, ladderBonusFor, profileForRating } from './profile-for-rating';

const T = '2p-adj-r4'; // weakest preset (level 1, 1000 nodes) has rating 604

describe('ladder bonus schedule', () => {
  it('MU_MAX at and below the weakest preset rating', () => {
    expect(ladderBonusFor(T, 604)).toBe(MU_MAX);
    expect(ladderBonusFor(T, 100)).toBe(MU_MAX);
  });
  it('0 from +100 above, linear between: 654 -> 7.5', () => {
    expect(MU_FADE_ELO).toBe(100);
    expect(ladderBonusFor(T, 704)).toBe(0);
    expect(ladderBonusFor(T, 2000)).toBe(0);
    expect(ladderBonusFor(T, 654)).toBeCloseTo(MU_MAX * 0.5, 12);
    expect(ladderBonusFor(T, 629)).toBeCloseTo(MU_MAX * 0.75, 12);
  });
  it('uses the weakest preset of the game type (r5: 635, docs/elo.md Extension 2026-12-19)', () => {
    expect(ladderBonusFor('2p-adj-r5', 635)).toBe(MU_MAX);
    expect(ladderBonusFor('2p-adj-r5', 685)).toBeCloseTo(MU_MAX / 2, 9); // 50 Elo above the weakest preset: half of the 100 Elo fade
    expect(ladderBonusFor('2p-adj-r5', 735)).toBe(0);
  });
});

describe('profileForRating', () => {
  it('weak rating: rung of the style table, style from the user, mu on (604: considerate 500 nodes rated 590, classic 1,000 nodes)', () => {
    const r = profileForRating(T, 604, 'considerate');
    expect(r.profile).toEqual({ style: 'considerate', nodes: 500, errorBudget: 0, ladderBonus: MU_MAX });
    expect(r.rung).toBe('n500');
    expect(r.levelPosition).toBeCloseTo(0, 9); // the slider shows the rating, not the node budget
    const c = profileForRating(T, 604, 'classic');
    expect(c.profile).toEqual({ style: 'classic', nodes: 1000, errorBudget: 0, ladderBonus: 0 });
    expect(c.rung).toBe('n1000');
    expect(profileForRating(T, 604, 'cooperative').rung).toBe('n1000'); // 540 is 64 away, 735 is 131
  });
  it('error-budget zone: 50 nodes plus L of the style table', () => {
    const k = profileForRating(T, -1000, 'cooperative'); // lowest cooperative rung e70 (-895)
    expect(k.profile).toMatchObject({ nodes: 50, errorBudget: 70, ladderBonus: MU_MAX, style: 'cooperative' });
    expect(k.levelPosition).toBeLessThan(-1.86);
    expect(profileForRating(T, -1000, 'considerate').profile).toMatchObject({ nodes: 50, errorBudget: 50, style: 'considerate' }); // e50 at -1030
    expect(profileForRating(T, -1000, 'classic').profile).toMatchObject({ nodes: 50, errorBudget: 55, style: 'classic' }); // e55 at -995
    expect(profileForRating(T, -113, 'classic').rung).toBe('e20'); // classic e20 at -115
  });
  it('classic style never gets a ladder gift', () => {
    expect(profileForRating(T, 604, 'classic').profile.ladderBonus).toBe(0);
  });
  it('rating 1000: the styles play their own rung (considerate 5,000 nodes, cooperative 20,000, classic 20,000); above the top of a style the classic table serves', () => {
    expect(profileForRating(T, 1000, 'considerate').profile).toEqual({ style: 'considerate', nodes: 5000, errorBudget: 0, ladderBonus: 0 });
    expect(profileForRating(T, 1000, 'cooperative').profile).toEqual({ style: 'cooperative', nodes: 20000, errorBudget: 0, ladderBonus: 0 });
    expect(profileForRating(T, 1000, 'classic').profile).toEqual({ style: 'classic', nodes: 20000, errorBudget: 0, ladderBonus: 0 });
    expect(profileForRating(T, 1135, 'considerate').profile).toMatchObject({ style: 'considerate', nodes: 20000 }); // the top rung of the style
    expect(profileForRating(T, 1140, 'considerate').profile).toEqual({ style: 'classic', nodes: 44721, errorBudget: 0, ladderBonus: 0 });
    expect(profileForRating(T, 1050, 'cooperative').profile).toEqual({ style: 'classic', nodes: 44721, errorBudget: 0, ladderBonus: 0 });
    expect(profileForRating(T, 1500, 'cooperative').profile.style).toBe('classic');
  });
  it('mu is 0 at and above 704 (rating 838 considerate: 2,236 nodes at 820)', () => {
    expect(profileForRating(T, 838, 'considerate').profile).toMatchObject({ nodes: 2236, ladderBonus: 0 });
  });
  it('other scales have no style tables: rating 635 on 2p-adj-r5 is the classic 1,000-node rung for every style', () => {
    for (const st of ['classic', 'considerate', 'cooperative'] as const) expect(profileForRating('2p-adj-r5', 635, st).rung).toBe('n1000');
  });
});
