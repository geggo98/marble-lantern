// The note below the action bar (UI spec, flow 8: states 8.2, 8.4, 8.5 to 8.9, 8.13 to 8.17, 8.24, 8.25; "A rebuild that waits"; criterion 63): which sentences stand there, for each phase and cause.
// Oracle: the gallery's notes (flows_b.py, flow 8) and the P5 draft rows; the rule "the note shows the help spec's line `Rebuilding the connection to [name] …` without seconds" while `rebuildAt` is set; W-RELAY
// ("the second sentence only while this player hides the IP address"; the note stays for the first relayed game: open question 9). Contribution: kills a wrong sentence, a wrong priority and a missing second sentence.
import { describe, expect, it } from 'vitest';
import type { ConnectionState } from '../game/types.ts';
import { gameNoteOf } from './game-note-state';
import type { NoteContext } from './game-note-state';
import { gameView, online } from './testing/game-views';

const ctx = (extra: Partial<NoteContext> = {}): NoteContext => ({ connection: online, hideIp: false, relayNoticeShown: true, lastPath: null, rebuilding: false, ...extra });
const keys = (g: Parameters<typeof gameNoteOf>[0], c: Partial<NoteContext> = {}): string[] | null => gameNoteOf(g, ctx(c))?.parts ?? null;

describe('phases without a note', () => {
  it('a challenge, a start and a finished game have none; a quiet game has none', () => {
    expect(keys(gameView('challenging'))).toBeNull();
    expect(keys(gameView('starting'))).toBeNull();
    expect(keys(gameView('over'))).toBeNull();
    expect(keys(gameView('playing'))).toBeNull();
  });
});

describe('the sentences of each state', () => {
  it('syncing: the check of the boards (8.13)', () => expect(keys(gameView('syncing'))).toEqual(['online.game.syncing']));
  it('playing, unconfirmed (8.14)', () => expect(keys(gameView('playing', { unconfirmed: true }))).toEqual(['online.game.note.unconfirmed']));
  it('playing, interrupted, the local player on turn (8.4) and after a move was made (8.24)', () => {
    expect(keys(gameView('playing', { interrupted: true, turn: 'local' }))).toEqual(['online.game.note.interrupted']);
    expect(keys(gameView('playing', { interrupted: true, turn: 1 }))).toEqual(['online.game.note.move_waits']);
  });
  it('waiting, lost: the app reconnects (8.5) or has stopped (8.15)', () => {
    expect(keys(gameView('waiting-for-opponent', { cause: 'lost', auto: true }))).toEqual(['online.game.note.lost_auto']);
    expect(keys(gameView('waiting-for-opponent', { cause: 'lost', auto: false }))).toEqual(['online.game.note.lost_stopped']);
  });
  it('waiting, relay limit (8.9): the line of W-ENDED, then that the game waits', () => {
    expect(keys(gameView('waiting-for-opponent', { cause: 'relay-limit' }))).toEqual(['online.strip.ended.relay_limit.detail', 'online.game.note.waits']);
  });
  it('waiting, traffic (8.16) and hidden (8.17)', () => {
    expect(keys(gameView('waiting-for-opponent', { cause: 'traffic' }))).toEqual(['online.game.note.traffic', 'online.game.note.waits']);
    expect(keys(gameView('waiting-for-opponent', { cause: 'hidden' }))).toEqual(['online.game.note.hidden']);
  });
});

describe('the service ended its connection', () => {
  it.each([
    ['idle', 'online.strip.ended.idle.detail'],
    ['traffic', 'online.strip.ended.traffic.detail'],
    ['delay', 'online.strip.ended.delay.detail'],
  ] as const)('a direct game goes on (%s: 8.6 to 8.8): the cause, then that the game goes on directly', (cause, detail) => {
    const connection: ConnectionState = { kind: 'ended', cause };
    expect(keys(gameView('playing', { path: 'direct' }), { connection })).toEqual([detail, 'online.game.note.goes_on_directly']);
  });
  it('a game on the path ws waits (8.25): the cause, then that the game runs through this server', () => {
    const connection: ConnectionState = { kind: 'ended', cause: 'traffic' };
    expect(keys(gameView('waiting-for-opponent', { cause: 'lost' }), { connection, lastPath: 'ws' })).toEqual(['online.strip.ended.traffic.detail', 'online.game.note.ws_server_ended']);
  });
  it('a lost direct game with the server ended says what a lost game says', () => {
    const connection: ConnectionState = { kind: 'ended', cause: 'idle' };
    expect(keys(gameView('waiting-for-opponent', { cause: 'lost', auto: true }), { connection, lastPath: 'direct' })).toEqual(['online.game.note.lost_auto']);
  });
});

describe('the first relayed game (8.2, W-RELAY)', () => {
  it('names the relay once: the first sentence, and the second only while this player hides the IP address', () => {
    expect(keys(gameView('playing', { path: 'relay' }), { relayNoticeShown: false })).toEqual(['online.relay.notice.first']);
    expect(keys(gameView('playing', { path: 'ws', relayOnly: true }), { relayNoticeShown: false, hideIp: true })).toEqual(['online.relay.notice.first', 'online.relay.notice.hidden']);
  });
  // "Play directly this time", or hiding switched on during the game: the other player has the address already, so the sentence would be false.
  it('the second sentence is missing while this player hides the IP address but the game had a session that was not relay-only', () => {
    expect(keys(gameView('playing', { path: 'relay', relayOnly: false }), { relayNoticeShown: false, hideIp: true })).toEqual(['online.relay.notice.first']);
    expect(keys(gameView('playing', { path: 'relay', relayOnly: true }), { relayNoticeShown: false, hideIp: false })).toEqual(['online.relay.notice.first']);
  });
  it('is gone once the notice has been shown, and never stands on a direct path', () => {
    expect(keys(gameView('playing', { path: 'relay' }), { relayNoticeShown: true })).toBeNull();
    expect(keys(gameView('playing', { path: 'direct' }), { relayNoticeShown: false })).toBeNull();
  });
  it('gives way to a more urgent note', () => {
    expect(keys(gameView('playing', { path: 'relay', unconfirmed: true }), { relayNoticeShown: false })).toEqual(['online.game.note.unconfirmed']);
  });
});

describe('a rebuild that waits or has been asked for (criterion 63)', () => {
  it('shows the line "Rebuilding the connection to [name] …" while rebuildAt is set, in every live phase, without a number', () => {
    for (const g of [gameView('syncing', { rebuildAt: 7 }), gameView('playing', { rebuildAt: 7 }), gameView('playing', { rebuildAt: 7, interrupted: true })]) {
      expect(keys(g), g.phase).toEqual(['online.game.rebuilding']);
    }
  });
  it('shows it after the click, until the view changes', () => {
    expect(keys(gameView('playing'), { rebuilding: true })).toEqual(['online.game.rebuilding']);
  });
  it('shows it for a link that waits, with the name of that link\'s contact', () => {
    const n = gameNoteOf(gameView('playing', { players: 3, links: [{ seat: 1, contactId: 'c1', phase: 'playing', rebuildAt: null }, { seat: 2, contactId: 'c2', phase: 'playing', rebuildAt: 9 }] } as never), ctx());
    expect(n?.parts).toEqual(['online.game.rebuilding']);
    expect(n?.contactId).toBe('c2');
  });
});
